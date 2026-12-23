import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import { Authority, pemOf } from "@hirz/certificates";
import type { DeliveryKind } from "@hirz/contracts";
import { $ } from "bun";
import { caller, motoServer, passing } from "../../servers/containers";
import type { Route } from "../clouds";
import { container } from "../container";
import { windows } from "../windows";
import { clouds, microsoft } from "./clouds";
import { googleAccount } from "./google-account";
import { answers, type StandIn, withToken } from "./stand-in";

export type Pair = { certificate: string; chain: string; key: string };
/** A place that shows a certificate. It refuses what its documentation says that it refuses. */
export type PlaceStand = {
  kind: DeliveryKind;
  connection: StandIn["connection"];
  settings: Record<string, unknown>;
  routes: Record<string, Route>;
  isWrite?: (request: Request, body: string) => boolean;
  /** What a visitor gets at this moment, as PEM. */
  served(): string | undefined | Promise<string | undefined>;
  /** What a visitor would get after the place has started anew. */
  kept?(): string | undefined;
  /** Every certificate with a key that lies there. */
  held(): string[] | Promise<string[]>;
  /** Somebody else puts another one into its place. */
  intrude(other: Pair): unknown;
  /** Whether what belongs to others is still as it was. */
  others?(): boolean | Promise<boolean>;
  /** What there is to choose, for each field. */
  choices?: Record<string, string>;
  /** What somebody finds who looks on the computer itself. */
  shell?(script: string): Promise<string>;
  /** Where it is seen from outside. */
  address?: string;
  stop?(): unknown;
};
type Table = Parameters<typeof answers>[0];

const text = (value: string) => Buffer.from(value, "base64").toString();
const first = (pem: string) => /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/.exec(pem)?.[0] ?? "";
const seen = (pem: string) => new X509Certificate(first(pem));
/** Whether the key belongs to the first certificate, as every one of them asks before it takes them. */
const fit = (certificate: string, key: string) => {
  try {
    return seen(certificate).checkPrivateKey(createPrivateKey(key));
  } catch {
    return false;
  }
};
const count = (pem: string) => pem.split("BEGIN CERTIFICATE").length - 1;
const reply = (status: number, body: object) => Response.json(body, { status });
const keyIn = (all: string) => /-----BEGIN (?:EC )?PRIV[^-]+-----[^-]+-----END[^-]+-----/.exec(all)?.[0] ?? "";

const notWritten = (words: RegExp) => (request: Request, body: string) =>
  !words.test(request.headers.get("x-amz-target")?.split(".")[1] ?? /Action=(\w+)/.exec(body)?.[1] ?? "Get");
const awsReads = notWritten(/^(Get|List|Describe)/);
/** The real answers of an emulator, in a region that belongs to this test. */
async function amazon(region: string) {
  const { port, connection } = await motoServer("ssm");
  const base = `http://127.0.0.1:${port}`;
  const signed = (service: string) =>
    `AWS4-HMAC-SHA256 Credential=test/20260101/${region}/${service}/aws4_request, SignedHeaders=host, Signature=x`;
  const json = (service: string, prefix: string) => (action: string, body: object) =>
    caller(base, {
      ...{ "content-type": "application/x-amz-json-1.1", authorization: signed(service) },
      "x-amz-target": `${prefix}.${action}`,
    })("POST", "/", body);
  const acm = json("acm", "CertificateManager");
  const form = async (service: string, version: string, action: string, fields: Record<string, string>) => {
    const body = new URLSearchParams({ Action: action, Version: version, ...fields });
    const response = await fetch(base, { method: "POST", headers: { authorization: signed(service) }, body });
    const xml = await response.text();
    if (!response.ok) throw new Error(`${action}: ${xml.slice(0, 300)}`);
    return (name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]+)</${name}>`, "g"))].map(([, one]) => one!);
  };
  const arns = async () =>
    (
      (await acm("ListCertificates", { Includes: { keyTypes: ["RSA_2048", "EC_prime256v1"] } }))
        .CertificateSummaryList ?? []
    ).map((one: { CertificateArn: string }) => one.CertificateArn) as string[];
  const pem = async (arn: string) => (await acm("GetCertificate", { CertificateArn: arn })).Certificate as string;
  for (const arn of await arns()) await acm("DeleteCertificate", { CertificateArn: arn });
  const bring = async ({ certificate, chain, key }: Pair, arn?: string) =>
    (
      await acm("ImportCertificate", {
        ...{ Certificate: btoa(certificate), CertificateChain: btoa(chain), PrivateKey: btoa(key) },
        ...(arn && { CertificateArn: arn }),
      })
    ).CertificateArn as string;
  return {
    ...{ json, form, arns, pem, bring },
    connection: ["aws", { ...connection[1], region }] as StandIn["connection"],
    routes: passing(port),
    isWrite: awsReads,
    held: async () => Promise.all((await arns()).map(pem)),
  };
}

const manager = "/nitro/v1/config";
const f5 = "/mgmt/tm";
export const placeStands = {
  async "aws-certificate-manager"(): Promise<PlaceStand> {
    const { arns, pem, bring, held, connection, routes, isWrite } = await amazon("eu-north-1");
    return {
      ...{ kind: "aws-certificate-manager", settings: {}, connection, routes, isWrite, held },
      served: async () => {
        const [one, ...more] = await arns();
        return one && !more.length ? pem(one) : undefined;
      },
      intrude: async (other) => bring(other, (await arns())[0]),
    };
  },
  async "aws-elastic-load-balancer"(first: Pair): Promise<PlaceStand> {
    const { form, pem, bring, held, connection, routes, isWrite } = await amazon("eu-south-1");
    const elb = (action: string, fields: Record<string, string>) =>
      form("elasticloadbalancing", "2015-12-01", action, fields);
    const subnets = (await form("ec2", "2016-11-15", "DescribeSubnets", {}))("subnetId");
    const [vpc] = (await form("ec2", "2016-11-15", "DescribeVpcs", {}))("vpcId");
    const name = `web-${crypto.randomUUID().slice(0, 8)}`;
    const made = await elb("CreateLoadBalancer", {
      ...{ Name: name, "Subnets.member.1": subnets[0]!, "Subnets.member.2": subnets[1]! },
    });
    const [balancer] = made("LoadBalancerArn");
    const [group] = (await elb("CreateTargetGroup", { Name: name, Protocol: "HTTP", Port: "80", VpcId: vpc! }))(
      "TargetGroupArn",
    );
    const [listener] = (
      await elb("CreateListener", {
        ...{ LoadBalancerArn: balancer!, Protocol: "HTTPS", Port: "443" },
        "Certificates.member.1.CertificateArn": await bring(first),
        "DefaultActions.member.1.Type": "forward",
        "DefaultActions.member.1.TargetGroupArn": group!,
      })
    )("ListenerArn");
    return {
      ...{ kind: "aws-elastic-load-balancer", connection, routes, isWrite, held },
      settings: { loadBalancer: balancer, listener },
      choices: { loadBalancer: balancer!, listener: listener! },
      served: async () => {
        const [arn] = (await elb("DescribeListeners", { "ListenerArns.member.1": listener! }))("CertificateArn");
        return pem(arn!).catch(() => undefined);
      },
      intrude: async (other) =>
        elb("ModifyListener", {
          ...{ ListenerArn: listener!, "Certificates.member.1.CertificateArn": await bring(other) },
        }),
      stop: () => elb("DeleteLoadBalancer", { LoadBalancerArn: balancer! }),
    };
  },
  async "aws-secrets-manager"(): Promise<PlaceStand> {
    const { json, connection, routes, isWrite } = await amazon("eu-west-3");
    const call = json("secretsmanager", "secretsmanager");
    const secret = `shop/tls-${crypto.randomUUID().slice(0, 8)}`;
    await call("CreateSecret", { Name: secret, SecretString: JSON.stringify({ SOMEBODY_ELSES: "theirs" }) });
    const read = async () => JSON.parse((await call("GetSecretValue", { SecretId: secret })).SecretString);
    const served = async () => {
      const { certificate, private_key } = await read();
      return certificate && fit(certificate, private_key) ? certificate : undefined;
    };
    return {
      ...{ kind: "aws-secrets-manager", settings: { secret }, connection, routes, isWrite, served },
      held: async () => [await served()].filter((one) => !!one),
      others: async () => (await read()).SOMEBODY_ELSES === "theirs",
      intrude: async ({ certificate, key }) =>
        call("PutSecretValue", {
          SecretId: secret,
          SecretString: JSON.stringify({ ...(await read()), certificate, private_key: key }),
        }),
    };
  },
  "azure-key-vault"(): PlaceStand {
    const folder = mkdtempSync(join(tmpdir(), "hirz-vault-"));
    let now: string | undefined;
    // Somebody deleted one of this name some days ago.
    let deleted = true;
    return {
      kind: "azure-key-vault",
      connection: ["azure", { tenantId: "tenant", clientId: "app", clientSecret: "service-token" }],
      settings: { vault: "shop", name: "web" },
      isWrite: ({ method, url }) => method !== "GET" && !/token|login/.test(url),
      routes: {
        ...microsoft("https://vault.azure.net"),
        "shop.vault.azure.net": answers(
          {
            "GET /certificates/web": () =>
              now
                ? { id: "web/1", cer: seen(now).raw.toString("base64") }
                : reply(404, { error: { code: "NotFound" } }),
            "POST /certificates/web/import": async ({ body }) => {
              if (deleted) return reply(409, { error: { code: "Conflict", message: "in a deleted state" } });
              if (body.policy.secret_props.contentType !== "application/x-pkcs12") return 400;
              const file = join(folder, "web.pfx");
              writeFileSync(file, Buffer.from(body.value, "base64"));
              const all = await $`openssl pkcs12 -in ${file} -nodes -passin pass:`.quiet().text();
              if (!fit(all, keyIn(all)) || count(all) < 2) return 400;
              now = first(all);
              return { id: "https://shop.vault.azure.net/certificates/web/2" };
            },
            "POST /deletedcertificates/web/recover": () => {
              deleted = false;
              return {};
            },
          },
          withToken("right"),
        ),
      },
      served: () => now,
      held: () => (now ? [now] : []),
      intrude: ({ certificate }) => {
        now = certificate;
      },
    };
  },
  chef(): PlaceStand {
    const { connection, routes, there } = clouds.chef();
    const fields = () => there.values;
    const served = () => {
      const { certificate, private_key } = fields();
      return certificate && fit(certificate, private_key!) ? certificate : undefined;
    };
    return {
      ...{ kind: "chef", connection, routes, served },
      settings: { bag: "shop", item: "prod" },
      choices: { bag: "shop" },
      held: () => [served()].filter((one) => !!one) as string[],
      others: () => fields().SOMEBODY_ELSES === "theirs",
      intrude: ({ certificate, key }) => {
        there.set("certificate", certificate);
        there.set("private_key", key);
      },
    };
  },
  "cloudflare-custom-certificate"(): PlaceStand {
    type One = { id: string; pem: string; looks: number; before?: string };
    const all = new Map<string, One>();
    let made = 0;
    const base = "/client/v4/zones/z1/custom_certificates";
    const show = ({ id, pem, looks }: One) => ({
      ...{ id, status: looks > 1 ? "active" : looks ? "initializing" : "pending" },
      hosts: ["shop.example.com"],
      expires_on: seen(pem).validToDate.toISOString(),
    });
    const right = ({ certificate, private_key, bundle_method }: any) =>
      fit(certificate, private_key) && count(certificate) > 1 && bundle_method === "ubiquitous";
    const add = (pem: string, before?: string) => {
      const one: One = { id: `cf-${++made}`, pem, looks: 0, ...(before && { before }) };
      all.set(one.id, one);
      return one;
    };
    const active = (one: One) => (one.looks > 1 ? one.pem : one.before);
    return {
      kind: "cloudflare-custom-certificate",
      connection: ["cloudflare", { token: "cf-token", account: "a1" }],
      settings: { zone: "z1" },
      choices: { zone: "z1" },
      routes: {
        "api.cloudflare.com": answers(
          {
            "GET /client/v4/accounts/a1/tokens/verify": () => ({ result: { status: "active" } }),
            "GET /client/v4/accounts/a1": () => ({ result: { name: "Shop" } }),
            "GET /client/v4/zones": () => ({ result: [{ id: "z1", name: "example.com" }] }),
            [`GET ${base}`]: () => ({ result: [...all.values()].map(show) }),
            [`GET ${base}/{id}`]: ({ params }) => {
              const one = all.get(params.id!);
              if (!one) return reply(404, { success: false, errors: [{ code: 1002, message: "Invalid certificate" }] });
              one.looks++;
              return { result: show(one) };
            },
            [`POST ${base}`]: ({ body }) => (right(body) ? { result: show(add(body.certificate)) } : 400),
            // The new one goes on under another number.
            [`PATCH ${base}/{id}`]: ({ params, body }) => {
              const old = all.get(params.id!);
              if (!old || !right(body)) return 400;
              all.delete(old.id);
              return { result: show(add(body.certificate, active(old))) };
            },
          },
          withToken("cf-token"),
        ),
      },
      served: () => [...all.values()].map(active).findLast((one) => !!one),
      held: () => [...all.values()].flatMap((one) => active(one) ?? one.pem),
      intrude: ({ certificate }) => {
        const [one] = all.values();
        one!.pem = certificate;
      },
    };
  },
  async "f5-big-ip"(): Promise<PlaceStand> {
    type File = { pem: string; key?: boolean };
    const files = new Map<string, File>();
    const uploads = new Map<string, string>();
    type Entry = { name: string; cert: string; key: string; chain: string };
    // The profile shows one with an RSA key already, for old visitors. That one is of no concern to us.
    const old = await Authority.make("old.example.com", "rsa-2048", 30);
    files.set("/Common/old.crt", { pem: old.certificate });
    files.set("/Common/old.key", { pem: old.key, key: true });
    const profile: { certKeyChain: Entry[] } = {
      certKeyChain: [{ name: "rsa", cert: "/Common/old.crt", key: "/Common/old.key", chain: "none" }],
    };
    let saved = structuredClone({ files, profile });
    const waiting = new Map<string, (() => void)[]>();
    const path = (name: string) => name.replaceAll("~", "/");
    const kindOf = (key: boolean) => (key ? "ssl-key" : "ssl-cert");
    const no = (message: string, code = 400) => reply(code, { code, message, errorStack: [], apiError: 3 });
    const read = (from: string) => uploads.get(from.replace("file:/var/config/rest/downloads/", ""));
    const later = (request: Request, work: () => void) => {
      const list = waiting.get(request.headers.get("x-f5-rest-coordination-id") ?? "");
      list ? list.push(work) : work();
      return {};
    };
    const uses = (name: string) =>
      profile.certKeyChain.some(({ cert, key, chain }) => [cert, key, chain].includes(name));
    const table: Table = {
      [`GET ${f5}/sys/version`]: () => ({ kind: "version" }),
      [`POST ${f5}/transaction`]: () => {
        const transId = 1000 + waiting.size;
        waiting.set(`${transId}`, []);
        return { transId };
      },
      [`PATCH ${f5}/transaction/{id}`]: ({ params, body }) => {
        const before = new Map(files);
        for (const work of waiting.get(params.id!)!) work();
        const pairs = [...files].filter(([name, one]) => !one.key && files.has(name.replace(/crt$/, "key")));
        const wrong = pairs.some(([name, { pem }]) => !fit(pem, files.get(name.replace(/crt$/, "key"))!.pem));
        if (!wrong && body.state === "VALIDATING") return { state: "COMPLETED" };
        files.clear();
        for (const [name, one] of before) files.set(name, one);
        return no("01070317:3: the key does not match the certificate");
      },
      [`POST ${f5}/sys/config`]: ({ body }) => {
        if (body.command !== "save") return no("unknown");
        saved = structuredClone({ files, profile });
        return {};
      },
      [`GET ${f5}/ltm/profile/client-ssl`]: () => ({ items: [{ name: "shop", fullPath: "/Common/shop" }] }),
      [`GET ${f5}/ltm/profile/client-ssl/~Common~shop`]: () => structuredClone(profile),
      [`PATCH ${f5}/ltm/profile/client-ssl/~Common~shop`]: ({ body }) => {
        const next = body.certKeyChain as Entry[];
        for (const { cert, key, chain } of next)
          if (!files.has(cert) || !files.has(key) || (chain !== "none" && !files.has(chain)))
            return no("01020036:3: The requested file was not found");
        const kinds = next.map(({ cert }) => seen(files.get(cert)!.pem).publicKey.asymmetricKeyType);
        if (new Set(kinds).size < kinds.length) return no("010717e3:3: only one certificate of each key type");
        profile.certKeyChain = next;
        return {};
      },
    };
    for (const isKey of [false, true]) {
      const base = `${f5}/sys/file/${kindOf(isKey)}`;
      const file = (sourcePath: string): File | undefined => {
        const pem = read(sourcePath);
        return pem === undefined || pem.includes("BEGIN CERT") === isKey ? undefined : { pem, key: isKey };
      };
      table[`GET ${base}/{name}`] = ({ params }) => {
        const one = files.get(path(params.name!));
        if (!one) return no("01020036:3: The requested file was not found", 404);
        if (isKey) return { name: params.name };
        const certificate = seen(one.pem);
        return {
          ...{ name: params.name, fingerprint: `SHA256/${certificate.fingerprint256}` },
          ...{ serialNumber: certificate.serialNumber, expirationDate: certificate.validToDate.getTime() / 1000 },
          keyType: certificate.publicKey.asymmetricKeyType === "ec" ? "ec-public" : "rsa-public",
        };
      };
      table[`POST ${base}`] = ({ body, request }) => {
        const one = file(body.sourcePath);
        const name = `/${body.partition}/${body.name}`;
        if (!one) return no("the file is not there");
        return files.has(name) ? no("01020066:3: already exists", 409) : later(request, () => files.set(name, one));
      };
      table[`PATCH ${base}/{name}`] = ({ params, body, request }) => {
        const one = file(body.sourcePath);
        return one ? later(request, () => files.set(path(params.name!), one)) : no("the file is not there");
      };
      table[`DELETE ${base}/{name}`] = ({ params }) => {
        const name = path(params.name!);
        if (uses(name)) return no("01070712:3: file is in use by a profile");
        return files.delete(name) ? undefined : no("not found", 404);
      };
    }
    const api = answers(table, withToken("f5-token", "x-f5-auth-token", ""));
    const shownBy = (state: typeof saved) =>
      state.files.get(state.profile.certKeyChain.find(({ name }) => name !== "rsa")?.cert ?? "")?.pem;
    let given = 0;
    return {
      kind: "f5-big-ip",
      connection: ["f5", { url: "https://bigip.example.com", user: "admin", password: "f5-password" }],
      settings: { profile: "/Common/shop" },
      choices: { profile: "/Common/shop" },
      isWrite: ({ method, url }) => method !== "GET" && !/login|\/uploads\//.test(url),
      routes: {
        "bigip.example.com": async (request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/mgmt/shared/authn/login") {
            const { username, password, loginProviderName } = (await request.json()) as Record<string, string>;
            const isRight = username === "admin" && password === "f5-password" && loginProviderName === "tmos";
            return isRight ? Response.json({ token: { token: "f5-token", timeout: 1200 } }) : no("no", 401);
          }
          const name = /\/file-transfer\/uploads\/(.+)$/.exec(pathname)?.[1];
          if (!name) return api(request);
          const part = await request.text();
          if (request.headers.get("content-range") !== `0-${part.length - 1}/${part.length}`) return no("range");
          uploads.set(name, part);
          return Response.json({ remainingByteCount: 0 });
        },
      },
      served: () => shownBy({ files, profile }),
      kept: () => shownBy(saved),
      held: () => [...files].filter(([name, { key }]) => !key && !/-chain|old/.test(name)).map(([, { pem }]) => pem),
      // The key may not lie in the folder for files that were sent.
      others: () =>
        ![...uploads.values()].some((one) => keyIn(one)) && profile.certKeyChain.some(({ name }) => name === "rsa"),
      intrude: ({ certificate, key }) => {
        const name = `/Common/theirs${++given}`;
        files.set(`${name}.crt`, { pem: certificate });
        files.set(`${name}.key`, { pem: key, key: true });
        const others = profile.certKeyChain.filter(({ name }) => name === "rsa");
        profile.certKeyChain = [...others, { name: "ec", cert: `${name}.crt`, key: `${name}.key`, chain: "none" }];
      },
    };
  },
  "gcp-certificate-manager"(): PlaceStand {
    const { connection, routes, token } = googleAccount();
    const base = "/v1/projects/shop-1/locations/global/certificates";
    let now: string | undefined;
    let coming: { pem: string; looks: number } | undefined;
    const take = ({ selfManaged: { pemCertificate, pemPrivateKey } }: any) => {
      if (!fit(pemCertificate, pemPrivateKey) || count(pemCertificate) < 2) return 400;
      coming = { pem: pemCertificate, looks: 0 };
      return { name: "projects/shop-1/locations/global/operations/op-1", done: false };
    };
    return {
      ...{ kind: "gcp-certificate-manager", connection, settings: { name: "web" } },
      isWrite: ({ method, url }) => method !== "GET" && !/token/.test(url),
      routes: {
        ...routes,
        "certificatemanager.googleapis.com": answers(
          {
            [`GET ${base}/web`]: () => (now ? { pemCertificate: now, selfManaged: {} } : 404),
            [`POST ${base}`]: ({ query, body }) =>
              now
                ? reply(409, { error: { status: "ALREADY_EXISTS" } })
                : query.get("certificateId") === "web"
                  ? take(body)
                  : 400,
            [`PATCH ${base}/web`]: ({ query, body }) => (query.get("updateMask") === "selfManaged" ? take(body) : 400),
            "GET /v1/projects/shop-1/locations/global/operations/op-1": () => {
              if (coming && ++coming.looks > 1) {
                now = coming.pem;
                coming = undefined;
              }
              return { name: "projects/shop-1/locations/global/operations/op-1", done: !coming };
            },
          },
          withToken(token),
        ),
      },
      served: () => now,
      held: () => (now ? [now] : []),
      intrude: ({ certificate }) => {
        now = certificate;
      },
    };
  },
  imperva(): PlaceStand {
    let now: string | undefined;
    const no = (res: number, res_message: string) => ({ res, res_message });
    const form =
      (work: (fields: Record<string, string>) => object) =>
      ({ text }: { text: string }) =>
        work(Object.fromEntries(new URLSearchParams(text)));
    const api = "/api/prov/v1";
    return {
      kind: "imperva",
      connection: ["imperva", { apiId: "42", apiKey: "imperva-key" }],
      settings: { site: "1234567" },
      isWrite: ({ url }) => /upload/.test(url),
      routes: {
        "my.imperva.com": async (request) => {
          const { headers } = request;
          if (headers.get("x-api-id") !== "42" || headers.get("x-api-key") !== "imperva-key")
            return Response.json(no(9411, "Authentication missing or invalid"));
          return answers({
            [`POST ${api}/account`]: () => ({ res: 0, account: { account_name: "Shop" } }),
            [`POST ${api}/sites/status`]: form(({ site_id }) =>
              site_id !== "1234567"
                ? no(9413, "Unknown/unauthorized site_id")
                : {
                    res: 0,
                    ssl: {
                      ...(now && {
                        custom_certificate: { active: true, expirationDate: seen(now).validToDate.getTime() },
                      }),
                    },
                  },
            ),
            [`POST ${api}/sites/customCertificate/upload`]: form(({ certificate, private_key, auth_type }) => {
              const pem = text(certificate!);
              if (!fit(pem, text(private_key!)) || auth_type !== "ECC") return no(3014, "Invalid certificate");
              now = pem;
              return { res: 0, res_message: "OK" };
            }),
          })(request);
        },
      },
      served: () => now,
      held: () => (now ? [now] : []),
      intrude: ({ certificate }) => {
        now = certificate;
      },
    };
  },
  "kemp-loadmaster"(): PlaceStand {
    const certs = new Map<string, string>();
    const middle = new Set<string>();
    let used: string[] = ["0123456789abcdef0123456789abcdef"];
    const no = (message: string) => reply(422, { code: 422, status: "fail", message });
    const list = (names: Iterable<string>) => {
      const cert = [...names].map((name) => ({ name, type: "X509" }));
      return { cert: cert.length === 1 ? cert[0] : cert };
    };
    const commands: Record<string, (body: any) => object> = {
      get: () => ({ version: "7.2.62.1" }),
      listcert: () => list(certs.keys()),
      listintermediate: () => list([...middle].map((name) => `${name}.pem`)),
      addintermediate: ({ cert, data }) => (count(text(data)) === 1 && middle.add(cert) ? {} : no("not a certificate")),
      addcert: ({ cert, data, replace }) => {
        const all = text(data);
        if (!fit(all, keyIn(all))) return no("the key does not match");
        if (certs.has(cert) !== (replace === "1")) return no("Filename already exists");
        certs.set(cert, first(all));
        return {};
      },
      delcert: ({ cert }) => (used.includes(cert) ? no("Certificate in use") : certs.delete(cert) ? {} : no("Unknown")),
      listvs: () => ({ VS: { Index: 3, NickName: "Shop", VSAddress: "10.0.0.5", VSPort: "443" } }),
      showvs: ({ vs }) => (vs === 3 ? { Index: 3, SSLAcceleration: true, CertFile: used } : no("Unknown VS")),
      modvs: ({ vs, CertFile }) => {
        const next = CertFile.split(" ");
        if (vs !== 3 || next.some((name: string) => !certs.has(name))) return no("Unknown certificate");
        used = next;
        return {};
      },
    };
    let theirs = 0;
    return {
      kind: "kemp-loadmaster",
      connection: ["kemp", { url: "https://lm.example.com", apiKey: "kemp-key" }],
      settings: { service: "3" },
      choices: { service: "3" },
      isWrite: (_, body) => /"cmd":"(add|del|mod)/.test(body),
      routes: {
        "lm.example.com": answers({
          "POST /accessv2": ({ body: { cmd, apikey, ...body } }) =>
            apikey !== "kemp-key"
              ? reply(401, { code: 401, status: "fail", message: "Unauthorized" })
              : (commands[cmd]?.(body) ?? no("Unknown command")),
        }),
      },
      served: () => certs.get(used[0]!),
      held: () => [...certs.values()],
      intrude: ({ certificate }) => {
        const name = `theirs${++theirs}`;
        certs.set(name, certificate);
        used = [name];
      },
    };
  },
  async "linux-server"(): Promise<PlaceStand> {
    const folder = mkdtempSync("/tmp/hirz-place-");
    // A certificate from before, as every such server has one.
    await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 5 -subj /CN=old.example.com -keyout ${folder}/web.key -out ${folder}/web.crt`.quiet();
    writeFileSync(
      join(folder, "web.conf"),
      "server { listen 443 ssl; ssl_certificate /tls/web.crt; ssl_certificate_key /tls/web.key; location / { return 200 'shop'; } }",
    );
    const home = await container("linuxserver/openssh-server:latest", {
      port: 2222,
      env: { USER_NAME: "deploy", USER_PASSWORD: "deploy-me", PASSWORD_ACCESS: "true" },
      args: ["-v", `${folder}:/tls`],
      ready: async (_, id) =>
        (
          await $`docker exec ${id} sh -c ${"ls /config/ssh_host_keys/ssh_host_ed25519_key.pub && pgrep sshd && echo 'deploy ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/deploy && chmod 440 /etc/sudoers.d/deploy"}`
            .quiet()
            .nothrow()
        ).exitCode === 0,
    });
    // The program that shows it runs on the same computer.
    const program = await container("nginx:alpine", {
      port: 443,
      args: [
        "-v",
        `${folder}:/tls:ro`,
        "-v",
        `${folder}/web.conf:/etc/nginx/conf.d/web.conf:ro`,
        "--pid",
        `container:${home.id}`,
      ],
      ready: async (at) => !!(await visit(at)),
    });
    const [host, port] = home.address.split(":");
    return {
      kind: "linux-server",
      connection: ["ssh", { host, port: Number(port), user: "deploy", password: "deploy-me" }],
      settings: {
        ...{ folder: "/tls", name: "web", files: "two", sudo: true, owner: "root", group: "users", keyMode: "640" },
        ...{ before: "test -s /tls/web.conf", after: "pkill -HUP -o nginx" },
      },
      routes: {},
      address: program.address,
      shell: (script) => home.run("sh", "-c", script),
      served: () => visit(program.address),
      held: async () => {
        // One may be taken away in the middle of it.
        const all = await home.run("sh", "-c", "for f in /tls/web.crt*; do cat $f 2>&1; echo; echo next; done");
        return all
          .split("next\n")
          .map(first)
          .filter((one) => !!one);
      },
      others: async () => (await home.run("stat", "-c", "%U:%G %a", "/tls/web.key")).trim() === "root:users 640",
      intrude: async ({ certificate, chain, key }) => {
        for (const [name, content] of [
          ["crt", certificate + chain],
          ["key", key],
        ])
          await $`docker exec -i ${home.id} sh -c ${`cat > /tls/web.${name}`} < ${new Response(content)}`.quiet();
        await home.run("pkill", "-HUP", "-o", "nginx");
        await Bun.sleep(300);
      },
      stop: async () => {
        await Promise.all([home.stop(), program.stop()]);
      },
    };
  },
  netscaler(): PlaceStand {
    type Cert = { certkey: string; cert: string; key?: string; link?: string };
    const state = {
      files: new Map<string, string>(),
      certs: new Map<string, Cert>(),
      bound: [] as { certkeyname: string; snicert?: boolean }[],
    };
    let saved = structuredClone(state);
    const { files, certs } = state;
    const no = (errorcode: number, message: string, status = 599) =>
      reply(status, { errorcode, message, severity: "ERROR" });
    const pemOfPair = ({ files, certs }: typeof state, name: string) => files.get(certs.get(name)?.cert ?? "");
    const show = ({ certkey, link }: Cert) => {
      const one = seen(pemOfPair(state, certkey)!);
      return {
        ...{ certkey, serial: one.serialNumber, clientcertnotafter: one.validTo, linkcertkeyname: link },
        publickey: one.publicKey.asymmetricKeyType === "ec" ? "id-ecPublicKey" : "rsaEncryption",
      };
    };
    const right = ({ cert, key }: Cert) =>
      files.has(cert) && (!key || (files.has(key) && fit(files.get(cert)!, files.get(key)!)));
    const pair = ({ body, query }: { body: any; query: URLSearchParams }) => {
      const one = body.sslcertkey as Cert & { linkcertkeyname?: string; nodomaincheck?: boolean };
      const there = certs.get(one.certkey);
      const action = query.get("action");
      if (!action) {
        if (there) return no(273, "Resource already exists", 409);
        if (!right(one)) return no(1614, "Certificate file not found or key does not match");
        certs.set(one.certkey, one);
        return {};
      }
      if (!there) return no(258, "No such resource", 404);
      if (action === "update") {
        if (!one.nodomaincheck || !right(one)) return no(1614, "It does not match");
        certs.set(one.certkey, { ...there, cert: one.cert, ...(one.key && { key: one.key }) });
      } else if (action === "unlink") delete there.link;
      else if (action === "link") {
        const above = one.linkcertkeyname!;
        if (!certs.has(above) || !seen(pemOfPair(state, one.certkey)!).checkIssued(seen(pemOfPair(state, above)!)))
          return no(1624, "It was not signed by this one");
        there.link = above;
      } else return no(1, "Unknown action");
      return {};
    };
    const theirs = { count: 0 };
    const binding = "sslvserver_sslcertkey_binding";
    const argsOf = (query: URLSearchParams) =>
      Object.fromEntries((query.get("args") ?? "").split(",").map((one) => one.split(/:(.*)/) as [string, string]));
    const usual = (from: typeof state) => {
      const name = from.bound.find(({ snicert }) => !snicert)?.certkeyname;
      return name && pemOfPair(from, name);
    };
    return {
      kind: "netscaler",
      connection: ["netscaler", { url: "https://ns.example.com", user: "hirz", password: "ns-password" }],
      settings: { server: "shop" },
      choices: { server: "shop" },
      routes: {
        "ns.example.com": answers(
          {
            [`GET ${manager}/nsversion`]: () => ({ nsversion: { version: "NetScaler NS14.1: Build 43.50.nc" } }),
            [`GET ${manager}/sslvserver`]: () => ({ sslvserver: [{ vservername: "shop" }] }),
            [`GET ${manager}/sslcertkey/{name}`]: ({ params }) => {
              const one = certs.get(params.name!);
              return one ? { errorcode: 0, sslcertkey: [show(one)] } : no(258, "No such resource", 404);
            },
            [`POST ${manager}/sslcertkey`]: pair,
            [`DELETE ${manager}/sslcertkey/{name}`]: ({ params }) => {
              const name = params.name!;
              if (state.bound.some(({ certkeyname }) => certkeyname === name)) return no(1549, "Certificate is in use");
              return certs.delete(name) ? {} : no(258, "No such resource", 404);
            },
            // Says 200 and nothing else when nothing is bound.
            [`GET ${manager}/${binding}/shop`]: () => ({
              errorcode: 0,
              ...(state.bound.length && { [binding]: state.bound }),
            }),
            [`PUT ${manager}/${binding}`]: ({ body }) => {
              const { certkeyname, vservername, snicert = false } = body[binding];
              if (!certs.get(certkeyname)?.key || vservername !== "shop") return no(258, "No such resource", 404);
              if (!snicert) state.bound = state.bound.filter((one) => one.snicert);
              state.bound.push({ certkeyname, snicert });
              return {};
            },
            [`DELETE ${manager}/${binding}/shop`]: ({ query }) => {
              const { certkeyname, snicert } = argsOf(query);
              const left = state.bound.filter(
                (one) => one.certkeyname !== certkeyname || String(!!one.snicert) !== (snicert ?? "false"),
              );
              if (left.length === state.bound.length) return no(258, "No such resource", 404);
              state.bound = left;
              return {};
            },
            [`POST ${manager}/systemfile`]: ({ body }) => {
              const { filename, filecontent, filelocation, fileencoding } = body.systemfile;
              if (files.has(filename)) return no(1642, "File already exists", 409);
              if (filelocation !== "/nsconfig/ssl" || fileencoding !== "BASE64") return no(1, "wrong");
              files.set(filename, text(filecontent));
              return {};
            },
            [`DELETE ${manager}/systemfile/{name}`]: ({ params, query }) =>
              decodeURIComponent(argsOf(query).filelocation!) === "/nsconfig/ssl" && files.delete(params.name!)
                ? {}
                : no(258, "No such resource", 404),
            [`POST ${manager}/nsconfig`]: ({ query }) => {
              if (query.get("action") !== "save") return 400;
              saved = structuredClone(state);
              return {};
            },
          },
          {
            allowed: ({ headers }) =>
              headers.get("x-nitro-user") === "hirz" && headers.get("x-nitro-pass") === "ns-password",
          },
        ),
      },
      served: () => usual(state),
      kept: () => usual(saved),
      held: () => [...certs.values()].filter(({ key }) => key).map(({ certkey }) => pemOfPair(state, certkey)!),
      intrude: ({ certificate, key }) => {
        const name = `theirs${++theirs.count}`;
        files.set(`${name}.crt`, certificate);
        files.set(`${name}.key`, key);
        certs.set(name, { certkey: name, cert: `${name}.crt`, key: `${name}.key` });
        state.bound = [...state.bound.filter((one) => one.snicert), { certkeyname: name, snicert: false }];
      },
    };
  },
  "nutanix-prism-central"(): PlaceStand {
    let now: string | undefined;
    let mark = 1;
    let coming: { pem: string; looks: number } | undefined;
    const path = "/api/clustermgmt/v4.2/config/clusters";
    const asked = new Set<string>();
    return {
      kind: "nutanix-prism-central",
      connection: ["nutanix", { url: "https://prism.example.com:9440", apiKey: "ntnx-key" }],
      settings: { cluster: "cluster-1" },
      choices: { cluster: "cluster-1" },
      routes: {
        "prism.example.com:9440": answers(
          {
            [`GET ${path}`]: () => ({ data: [{ extId: "cluster-1", name: "Main" }] }),
            [`GET ${path}/cluster-1/ssl-certificate`]: () =>
              Response.json(
                { data: { ...(now && { publicCertificate: btoa(now) }), privateKeyAlgorithm: "RSA_2048" } },
                { headers: { etag: `mark-${mark}` } },
              ),
            [`PUT ${path}/cluster-1/ssl-certificate`]: ({ body, request: { headers } }) => {
              const id = headers.get("ntnx-request-id")!;
              if (headers.get("if-match") !== `mark-${mark}` || asked.has(id)) return 412;
              asked.add(id);
              const pem = text(body.publicCertificate);
              if (!fit(pem, text(body.privateKey)) || body.privateKeyAlgorithm !== "ECDSA_256" || !body.caChain)
                return 400;
              coming = { pem, looks: 0 };
              return reply(202, { data: { extId: "task-1" } });
            },
            "GET /api/prism/v4.2/config/tasks/task-1": () => {
              if (!coming) return { data: { status: "SUCCEEDED" } };
              // Its own web server is away for a moment.
              if (++coming.looks === 1) return 503;
              now = coming.pem;
              mark++;
              coming = undefined;
              return { data: { status: "RUNNING" } };
            },
          },
          withToken("ntnx-key", "x-ntnx-api-key", ""),
        ),
      },
      served: () => now,
      held: () => (now ? [now] : []),
      intrude: ({ certificate }) => {
        now = certificate;
      },
    };
  },
  "palo-alto-networks": () => paloAlto(false),
  "palo-alto-networks-ssl-tls-profile": () => paloAlto(true),
  async "windows-certificate-store"(): Promise<PlaceStand> {
    const box = await windows("web", windowsStore, (script, input) => [
      script.replaceAll("$k.Key.UniqueName", "('key-'+$x.Thumbprint)").replaceAll("$x.FriendlyName=", "$called="),
      input,
    ]);
    await box.pwsh("[void](New-Item -ItemType Directory -Force /c/store/My,/c/store/CA,/c/keys)");
    const pemsOf = (text: string) => text.split(/(?<=END CERTIFICATE-----)/).flatMap((one) => first(one) || []);
    const lines = async (script: string) => (await box.pwsh(script))[0].split(/\r?\n/).filter(Boolean);
    return {
      kind: "windows-certificate-store",
      connection: box.connection,
      settings: {
        ...{ site: "Default Web Site", readers: ["NT AUTHORITY\\NETWORK SERVICE"] },
        after: "[void](Get-Content /c/bound)",
      },
      choices: { site: "Default Web Site" },
      routes: box.routes,
      isWrite: box.isWrite,
      served: async () => pemsOf(await box.sh('cat "/c/store/My/$(cat /c/bound).pem"'))[0],
      held: async () => pemsOf(await box.sh("cat /c/store/My/*.pem")),
      others: async () =>
        (await lines('Get-Content /c/bound|%{Get-Content "/c/keys/key-$_.acl"}')).join().includes("NETWORK SERVICE"),
      intrude: async ({ certificate, key }) => {
        const folder = mkdtempSync(join(tmpdir(), "hirz-pfx-"));
        writeFileSync(`${folder}/a.pem`, `${certificate}\n${key}`);
        const pfx = Buffer.from(
          await $`openssl pkcs12 -export -in ${folder}/a.pem -passout pass:x`.quiet().arrayBuffer(),
        ).toString("base64");
        const thumbprint = seen(certificate).fingerprint.replaceAll(":", "");
        await box.pwsh(
          `[IO.File]::WriteAllBytes('/c/store/My/${thumbprint}.pfx',[Convert]::FromBase64String([Console]::In.ReadLine()));Set-Content /c/bound '${thumbprint}'`,
          `${pfx}\n`,
        );
        await box.sh(`cat > /c/store/My/${thumbprint}.pem <<'end'\n${certificate}\nend`);
      },
      stop: box.stop,
    };
  },
  async "windows-server"(): Promise<PlaceStand> {
    // Its files lie in /c, and only the rights and the people of Windows are played.
    const inside = (text: string) => text.replaceAll("C:\\\\certs\\\\", "/c/certs/");
    const box = await windows("files", windowsFiles, (script, input) => [
      script
        .replaceAll("[Security.Principal.WindowsIdentity]::GetCurrent()", "@{User=@{Value='S-1-5-21-1-500'}}")
        .replaceAll("New-Object Security.", "New-Right Security."),
      inside(input),
    ]);
    await box.pwsh("[void](New-Item -ItemType Directory -Force /c/certs,/c/shown)");
    const file = async (path: string) => first(await box.sh(`cat '${path}'`)) || undefined;
    return {
      kind: "windows-server",
      connection: box.connection,
      settings: {
        ...{ folder: "C:\\certs", name: "web", files: "three", readers: ["SHOP\\web"] },
        // The program that shows it takes the file only when somebody tells it to.
        after: "Copy-Item /c/certs/web.crt /c/shown/web.crt",
      },
      routes: box.routes,
      isWrite: box.isWrite,
      served: () => file("/c/shown/web.crt"),
      held: async () => {
        const names = (await box.sh("ls -A /c/certs")).split("\n").filter((name) => /^web\.crt/.test(name));
        const all = await Promise.all(names.map((name) => file(`/c/certs/${name}`)));
        return all.filter((one) => !!one) as string[];
      },
      others: async () => (await box.sh("cat /c/certs/web.key.acl")).includes("SHOP\\web Read"),
      intrude: async ({ certificate }) => {
        await box.pwsh(
          "$t=[Console]::In.ReadToEnd();'/c/certs/web.crt','/c/shown/web.crt'|%{Set-Content $_ $t}",
          certificate,
        );
      },
      stop: box.stop,
    };
  },
} satisfies Record<DeliveryKind, (first: Pair) => PlaceStand | Promise<PlaceStand>>;

/** What somebody gets who opens the address. */
function visit(address: string): Promise<string | undefined> {
  const [host, port] = address.split(":");
  return new Promise((done) => {
    const socket = connect({
      host: host!,
      port: Number(port),
      servername: "shop.example.com",
      rejectUnauthorized: false,
    });
    const end = (pem?: string) => {
      socket.destroy();
      done(pem);
    };
    socket.setTimeout(3000, () => end());
    socket.on("error", () => end());
    socket.on("secureConnect", () => end(pemOf("CERTIFICATE", socket.getPeerCertificate().raw)));
  });
}

/** A firewall. What somebody changes counts only once it was committed. */
export function paloAlto(withProfile: boolean, template?: string): PlaceStand {
  type Config = { certs: Map<string, { pem: string; key?: boolean }>; profile: string | undefined };
  const candidate: Config = { certs: new Map(), profile: undefined };
  // Panorama keeps its own, and the firewalls get theirs only when it is sent on.
  const running = { own: structuredClone(candidate), device: structuredClone(candidate) };
  const jobs = new Map<string, { looks: number; done: () => void }>();
  const xml = (status: string, body = "", code = "") =>
    new Response(`<response status="${status}"${code && ` code="${code}"`}>${body}</response>`);
  const no = (message: string, code = "") => xml("error", `<msg><line><![CDATA[${message}]]></line></msg>`, code);
  const device = "/config/devices/entry[@name='localhost.localdomain']";
  const root = template ? `${device}/template/entry[@name='${template}']/config` : "/config";
  const job = (done: () => void) => {
    const id = `${jobs.size + 1}`;
    jobs.set(id, { looks: 0, done });
    return xml("success", `<result><msg><line>Job enqueued</line></msg><job>${id}</job></result>`, "19");
  };
  const entry = (name: string, inside: string) =>
    xml("success", `<result><entry name="${name}">${inside}</entry></result>`);
  const name = "web";
  const config = ({ action, xpath, element }: Record<string, string>) => {
    if (xpath === `${device}/template/entry/@name`)
      return xml("success", `<result><entry name="${template}"/></result>`);
    if (xpath === `${device}/template-stack/entry/@name`) return xml("success", '<result><entry name="all"/></result>');
    if (xpath === `${device}/template-stack/entry[@name='all']/templates`)
      return xml("success", `<result><templates><member>${template}</member></templates></result>`);
    if (!xpath!.startsWith(`${root}/shared/`)) return no("No such node", "7");
    const rest = xpath!.slice(root.length + 8);
    const from = action === "show" ? running.own : candidate;
    if (rest === "ssl-tls-service-profile/entry/@name") return xml("success", '<result><entry name="shop"/></result>');
    if (rest === "ssl-tls-service-profile/entry[@name='shop']") {
      if (action !== "set")
        return entry("shop", `<protocol-settings/>${from.profile ? `<certificate>${from.profile}</certificate>` : ""}`);
      const next = /^<certificate>([^<]+)<\/certificate>$/.exec(element!)?.[1];
      if (!next || !candidate.certs.get(next)?.key) return no("certificate is not a valid reference");
      candidate.profile = next;
      return xml("success", "", "20");
    }
    const cert = /^certificate\/entry\[@name='([^']+)'\]$/.exec(rest)?.[1];
    if (!cert || cert.length > 31 || !from.certs.has(cert)) return no("No such node", "7");
    if (action !== "delete") return entry(cert, `<public-key>${from.certs.get(cert)!.pem}</public-key>`);
    if (candidate.profile === cert) return no(`${cert} cannot be deleted because of references from: shop`, "10");
    candidate.certs.delete(cert);
    return xml("success", "", "20");
  };
  const shownBy = ({ certs, profile }: Config) => certs.get(withProfile ? (profile ?? "") : name)?.pem;
  let theirs = 0;
  return {
    kind: withProfile ? "palo-alto-networks-ssl-tls-profile" : "palo-alto-networks",
    connection: ["palo-alto", { url: "https://fw.example.com", user: "hirz", password: "pan-password" }],
    settings: { ...(withProfile ? { profile: "shop" } : { name }), ...(template && { template }) },
    choices: { ...(withProfile && { profile: "shop" }), ...(template && { template }) },
    isWrite: ({ url }, body) => /type=import/.test(url) || /type=commit|action=(set|delete)/.test(body),
    routes: {
      "fw.example.com": async (request) => {
        const query = Object.fromEntries(new URL(request.url).searchParams);
        if (query.type === "import") {
          if (request.headers.get("x-pan-key") !== "pan-key") return no("Invalid credentials", "403");
          const file = (await request.formData()).get("file") as File;
          const all = await file.text();
          const { "certificate-name": cert = "", category, passphrase, "target-tpl": target } = query;
          if (cert.length > 31 || target !== template) return no("wrong name or template");
          const key = category === "keypair";
          if (key) {
            const locked = /-----BEGIN ENCRYPTED [\s\S]+?-----END[^-]+-----/.exec(all)?.[0] ?? "";
            const open = createPrivateKey({ key: locked, passphrase: passphrase! });
            if (!seen(all).checkPrivateKey(open)) return no("the key does not match");
          }
          candidate.certs.set(cert, { pem: first(all), key });
          return xml("success", `<result>Successfully imported ${cert} into candidate configuration</result>`);
        }
        const fields = Object.fromEntries(new URLSearchParams(await request.text()));
        if (fields.type === "keygen")
          return fields.user === "hirz" && fields.password === "pan-password"
            ? xml("success", "<result><key>pan-key</key></result>")
            : no("Invalid Credential", "403");
        if (request.headers.get("x-pan-key") !== "pan-key") return no("Invalid credentials", "403");
        if (fields.type === "config") return config(fields);
        if (fields.type === "commit") {
          if (fields.action === "all")
            return job(() => {
              running.device = structuredClone(running.own);
            });
          if (!fields.cmd!.includes("<admin><member>hirz</member></admin>")) return no("only one's own changes");
          return job(() => {
            running.own = structuredClone(candidate);
            if (!template) running.device = structuredClone(candidate);
          });
        }
        if (fields.cmd!.includes("<system>"))
          return xml("success", "<result><system><hostname>fw-1</hostname></system></result>");
        const id = /<id>(\d+)<\/id>/.exec(fields.cmd!)?.[1];
        const one = jobs.get(id ?? "");
        if (!one) return no("unknown job");
        if (++one.looks === 1)
          return xml("success", "<result><job><status>ACT</status><result>PEND</result></job></result>");
        if (one.looks === 2) one.done();
        return xml("success", "<result><job><status>FIN</status><result>OK</result></job></result>");
      },
    },
    served: () => shownBy(running.device),
    held: () => [...running.device.certs.values()].filter(({ key }) => key).map(({ pem }) => pem),
    intrude: ({ certificate }) => {
      const cert = withProfile ? `theirs${++theirs}` : name;
      for (const one of [candidate, running.own, running.device]) {
        one.certs.set(cert, { pem: certificate, key: true });
        if (withProfile) one.profile = cert;
      }
    },
  };
}

/** What Windows has and others do not: people with rights to files. Each file gets a second one that says who may read it. */
const rights = `
function New-Right { param([Parameter(Position=0)][string]$type,[Parameter(Position=1)]$given)
  switch -regex ($type){
    'FileSecurity$' { $o=[pscustomobject]@{rules=@()};$o|Add-Member ScriptMethod SetAccessRuleProtection {};$o|Add-Member ScriptMethod AddAccessRule {$this.rules+=$args[0]};$o }
    'SecurityIdentifier$' { $given }
    'FileSystemAccessRule$' { ($given[0..1] -join ' ') }
  }
}
function Get-Acl { param($LiteralPath) $o=New-Right Security.AccessControl.FileSecurity;if(Test-Path "$LiteralPath.acl"){$o.rules=@(Get-Content "$LiteralPath.acl")};$o }
function Set-Acl { param($LiteralPath,$AclObject) Set-Content "$LiteralPath.acl" $AclObject.rules }
`;
const windowsFiles = rights;
/** The store and the web server of Windows, with one file for each certificate. */
const windowsStore = `${rights}
function Import-Module {}
function File { param($path) $n=($path -split '\\\\')[-2,-1] -join '/';"/c/store/$n.pfx" }
function Read-Pfx { param($f) [Security.Cryptography.X509Certificates.X509CertificateLoader]::LoadPkcs12FromFile($f,'x',4) }
function Test-Path { param([Parameter(Position=0)]$Path) if("$Path" -like 'Cert:*'){[IO.File]::Exists((File $Path))}else{[IO.File]::Exists($Path) -or [IO.Directory]::Exists($Path)} }
function Get-Item { param([Parameter(Position=0)]$Path) if(Test-Path $Path){Read-Pfx (File $Path)} }
function Remove-Item { param([Parameter(Position=0)]$Path,[switch]$DeleteKey) if(-not $DeleteKey){throw 'the key stays'};[IO.File]::Delete((File $Path));[IO.File]::Delete((File $Path).Replace('.pfx','.pem')) }
function Get-Website { [pscustomobject]@{Name='Default Web Site'} }
function netsh { if(Test-Path /c/bound){"    Certificate Hash             : $((Get-Content /c/bound).ToLower())"} }
function Get-WebBinding { param($Name,$Protocol) if($Name -eq 'Default Web Site' -and $Protocol -eq 'https'){
  $h=if(Test-Path /c/bound){Get-Content /c/bound};$o=[pscustomobject]@{bindingInformation='*:443:shop.example.com';certificateHash=$h;certificateStoreName='My'}
  $o|Add-Member ScriptMethod AddSslCertificate {if(-not(Test-Path "Cert:\\LocalMachine\\$($args[1])\\$($args[0])")){throw 'A specified logon session does not exist.'};Set-Content /c/bound $args[0]};$o } }
function Get-ChildItem { param([Parameter(Position=0)]$Path,[switch]$Recurse,[switch]$Force,$Filter) if($Filter){[pscustomobject]@{FullName="/c/keys/$Filter"}}else{Microsoft.PowerShell.Management\\Get-ChildItem $Path} }
function New-Object { param([Parameter(Position=0)][string]$TypeName,[Parameter(Position=1)]$ArgumentList)
  if($TypeName -like 'Security.AccessControl.*' -or $TypeName -like '*.SecurityIdentifier'){return New-Right $TypeName $ArgumentList}
  if($TypeName -like '*.X509Store'){$o=[pscustomobject]@{at="/c/store/$($ArgumentList[0])"};$o|Add-Member ScriptMethod Open {};$o|Add-Member ScriptMethod Close {}
    $o|Add-Member ScriptMethod Add {$c=$args[0];if($c.HasPrivateKey -and $c.FriendlyName -eq '' -and $IsWindows){throw 'name'};[IO.File]::WriteAllBytes("$($this.at)/$($c.Thumbprint).pfx",$c.Export('Pfx','x'));[IO.File]::WriteAllText("$($this.at)/$($c.Thumbprint).pem",$c.ExportCertificatePem())};return $o}
  return ,[Activator]::CreateInstance([type]$TypeName) }
`;

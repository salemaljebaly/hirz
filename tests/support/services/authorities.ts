import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { Authority, bytesOf, pemOf, readCertificate, readRequest, type Usage } from "@hirz/certificates";
import type { CertificateServiceKind, ConnectionKind } from "@hirz/contracts";
import { $ } from "bun";
import type { Route } from "../clouds";
import type { DnsServer } from "../dns";
import { googleAccount } from "./google-account";
import { answers, withToken } from "./stand-in";

/** An authority of others. It behaves as its documentation says, and signs with a key of its own. */
export type AuthorityStand = {
  connection: [ConnectionKind, Record<string, unknown>];
  service: CertificateServiceKind;
  settings: Record<string, unknown>;
  routes: Record<string, Route>;
  isWrite?: (request: Request, body: string) => boolean;
  /** How many certificates it was asked for. */
  placed(): number;
  /** The serial numbers that it has revoked. */
  revoked(): string[] | Promise<string[]>;
  root(): string;
  /** Refuses the next one that it is asked for. */
  refuse?(): void;
  /** What it has to choose from, for each field. */
  choices?: Record<string, string>;
  stop?(): unknown;
};
const no = (status: number, body: object = {}) => Response.json(body, { status });
const plain = (pem: string) => pem.replace(/-----[^-]+-----|\s/g, "");
const serialOf = (pem: string) => readCertificate(pem).serial;
type Order = { id: string; pem: string; key?: string; looks: number; token?: string; csr?: string; refused?: boolean };

/** A root, one below it, and what they have signed. */
async function house(name: string) {
  const root = await Authority.make(`${name} root`, "ecdsa-p256", 3650, { pathLength: 1 });
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const certificate = root.signAuthority({ name: `${name} authority`, key: publicKey, days: 3000, pathLength: 0 });
  const middle = Authority.read({ certificate, key: privateKey.export({ type: "pkcs8", format: "pem" }) as string });
  const all: Order[] = [];
  const gone: string[] = [];
  let refuses = false;
  const sign = (names: string[], key: KeyObject, days: number, usages: Usage[]) =>
    middle.sign({ name: names[0] ?? "", names, key, days, for: usages });
  return {
    root: () => root.certificate,
    middle: certificate,
    chain: `${certificate}${root.certificate}`,
    all,
    placed: () => all.length,
    revoked: () => gone,
    refuse: () => {
      refuses = true;
    },
    by: (id: string | undefined) => all.find((one) => one.id === id),
    order(csr: string, days: number, more: Partial<Order> = {}) {
      const { names, key, usages } = readRequest(csr);
      const pem = sign(names, key, days, usages.length ? usages : ["server"]);
      const made: Order = { id: `${1000 + all.length}`, pem, looks: 0, csr, refused: refuses, ...more };
      refuses = false;
      all.push(made);
      return made;
    },
    /** For one that makes the key itself. */
    make(names: string[], days: number, more: Partial<Order> = {}) {
      const { privateKey: own, publicKey: open } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const key = own.export({ type: "pkcs8", format: "pem" }) as string;
      const made: Order = {
        id: crypto.randomUUID(),
        pem: sign(names, open, days, ["server"]),
        key,
        looks: 0,
        refused: refuses,
        ...more,
      };
      refuses = false;
      all.push(made);
      return made;
    },
    /** False when it was revoked before, or was never signed here. */
    revoke(serial: string) {
      if (gone.includes(serial) || !all.some(({ pem }) => serialOf(pem) === serial)) return false;
      gone.push(serial);
      return true;
    },
  };
}
const reasons = ["unspecified", "keyCompromise", "affiliationChanged", "superseded", "cessationOfOperation"];
const awsKeys = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", region: "eu-west-1" };
const awsSignIn = {
  "sts.eu-west-1.amazonaws.com": answers({ "POST /": () => "<R><Arn>arn:aws:iam::1:user/ada</Arn></R>" }),
};
/** One address, and the name of the action in a header. */
const byAction = (
  service: string,
  table: Record<string, (body: any) => Response | object>,
): { routes: Record<string, Route>; isWrite: (request: Request) => boolean } => ({
  routes: {
    [`${service}.eu-west-1.amazonaws.com`]: async (request) => {
      const signed = request.headers.get("authorization")?.includes(`/eu-west-1/${service}/aws4_request`);
      const action = request.headers.get("x-amz-target")!.split(".")[1]!;
      if (!signed || !table[action]) return no(400, { __type: "UnknownOperationException" });
      const answer = table[action](await request.json());
      return answer instanceof Response ? answer : Response.json(answer);
    },
  },
  isWrite: (request) => /\.(Request|Issue|Revoke)/.test(request.headers.get("x-amz-target") ?? ""),
});

export const authorityStands = {
  async "aws-acm"(dns: DnsServer): Promise<AuthorityStand> {
    const { all, by, chain, ...ca } = await house("Amazon");
    const arn = (id: string) => `arn:aws:acm:eu-west-1:1:certificate/${id}`;
    const of = (body: { CertificateArn: string }) => by(body.CertificateArn.split("/").at(-1));
    const names = new Map<string, string[]>();
    const record = (name: string) => ({
      Name: `_x1.${name.replace("*.", "")}.`,
      Type: "CNAME",
      Value: "_y1.acm-validations.aws.",
    });
    const dead = new Set<string>();
    const api = byAction("acm", {
      RequestCertificate({
        DomainName,
        SubjectAlternativeNames = [DomainName],
        Tags,
        IdempotencyToken,
        ValidationMethod,
        Options,
      }) {
        if (!/^\w{1,32}$/.test(IdempotencyToken) || ValidationMethod !== "DNS" || Options.Export !== "ENABLED")
          return no(400, { __type: "ValidationException" });
        // The same token within an hour is the same order.
        const same = all.find(({ token }) => token === IdempotencyToken);
        const made =
          same ?? ca.make([...new Set([DomainName, ...SubjectAlternativeNames])], 198, { token: Tags[0].Value });
        names.set(made.id, SubjectAlternativeNames);
        return { CertificateArn: arn(made.id) };
      },
      ListCertificates: () => ({
        CertificateSummaryList: all.map((one) => ({ CertificateArn: arn(one.id), DomainName: names.get(one.id)![0] })),
      }),
      ListTagsForCertificate: (body) => ({ Tags: [{ Key: "hirz-order", Value: of(body)!.token }] }),
      DescribeCertificate(body) {
        const one = of(body)!;
        if (ca.revoked().includes(serialOf(one.pem))) return { Certificate: { Status: "REVOKED" } };
        if (one.refused) return { Certificate: { Status: "FAILED", FailureReason: "DOMAIN_NOT_ALLOWED" } };
        const all = names.get(one.id)!.map((name) => {
          const { Name, Type, Value } = record(name);
          const good = dns.get(Name.slice(0, -1), "CNAME")[0] === Value.slice(0, -1);
          return {
            DomainName: name,
            ValidationStatus: good ? "SUCCESS" : "PENDING_VALIDATION",
            good,
            ResourceRecord: { Name, Type, Value },
          };
        });
        const issued = all.every(({ good }) => good);
        // Right after the request the records are not known yet.
        const first = one.looks++ === 0;
        return {
          Certificate: {
            Status: issued && !first ? "ISSUED" : "PENDING_VALIDATION",
            DomainValidationOptions: all.map(({ good: _, ResourceRecord, ...rest }) => ({
              ...rest,
              ...(!first && { ResourceRecord }),
            })),
          },
        };
      },
      ExportCertificate(body) {
        const one = of(body)!;
        const passphrase = Buffer.from(body.Passphrase, "base64").toString();
        const key = createPrivateKey(one.key!).export({
          type: "pkcs8",
          format: "pem",
          cipher: "aes-256-cbc",
          passphrase,
        });
        return { Certificate: one.pem, CertificateChain: chain, PrivateKey: key };
      },
      RevokeCertificate(body) {
        if (!/^[A-Z_]+$/.test(body.RevocationReason)) return no(400, { __type: "ValidationException" });
        return ca.revoke(serialOf(of(body)!.pem))
          ? { CertificateArn: body.CertificateArn }
          : no(409, { __type: "ConflictException" });
      },
      DeleteCertificate(body) {
        dead.add(body.CertificateArn);
        return {};
      },
    });
    return {
      ...ca,
      ...{ service: "aws-acm", settings: {}, connection: ["aws", awsKeys], isWrite: api.isWrite },
      routes: { ...awsSignIn, ...api.routes },
    };
  },

  async "aws-pca"(): Promise<AuthorityStand> {
    const { all, by, chain, middle, ...ca } = await house("Private");
    const authority = "arn:aws:acm-pca:eu-west-1:1:certificate-authority/ca-1";
    const api = byAction("acm-pca", {
      ListCertificateAuthorities: () => ({
        CertificateAuthorities: [
          { Arn: "arn:old", Status: "DELETED", CertificateAuthorityConfiguration: {} },
          { Arn: authority, Status: "ACTIVE", CertificateAuthorityConfiguration: { Subject: { CommonName: "Shop" } } },
        ],
      }),
      DescribeCertificateAuthority: () => ({
        CertificateAuthority: { CertificateAuthorityConfiguration: { SigningAlgorithm: "SHA256WITHECDSA" } },
      }),
      IssueCertificate(body) {
        const { Csr, Validity, IdempotencyToken, TemplateArn, SigningAlgorithm, CertificateAuthorityArn } = body;
        const good =
          CertificateAuthorityArn === authority &&
          SigningAlgorithm === "SHA256WITHECDSA" &&
          /^arn:aws:acm-pca:::template\/EndEntity(ServerAuth|ClientAuth)?Certificate\/V1$/.test(TemplateArn);
        if (!good || Validity.Type !== "DAYS") return no(400, { __type: "InvalidArgsException" });
        const same = all.find(({ token }) => token === IdempotencyToken);
        const made =
          same ?? ca.order(Buffer.from(Csr, "base64").toString(), Validity.Value, { token: IdempotencyToken });
        return { CertificateArn: `${authority}/certificate/${made.id}` };
      },
      GetCertificate({ CertificateArn }) {
        const one = by(CertificateArn.split("/").at(-1))!;
        if (one.refused) return no(400, { __type: "RequestFailedException" });
        if (one.looks++ === 0) return no(400, { __type: "RequestInProgressException" });
        return { Certificate: one.pem, CertificateChain: chain };
      },
      RevokeCertificate({ CertificateSerial, RevocationReason }) {
        if (!CertificateSerial.includes(":") || !/^[A-Z_]+$/.test(RevocationReason))
          return no(400, { __type: "InvalidRequestException" });
        return ca.revoke(CertificateSerial.replaceAll(":", "").toLowerCase())
          ? {}
          : no(400, { __type: "RequestAlreadyProcessedException" });
      },
    });
    return {
      ...ca,
      ...{ service: "aws-pca", settings: { authority }, connection: ["aws", awsKeys], isWrite: api.isWrite },
      choices: { authority },
      routes: { ...awsSignIn, ...api.routes },
    };
  },

  async "gcp-cas"(): Promise<AuthorityStand> {
    const google = googleAccount();
    const { by, chain: _, middle, ...ca } = await house("Google");
    const base = "/v1/projects/shop-1/locations";
    const at = `${base}/europe-west1/caPools/web/certificates`;
    const show = (id: string) => {
      const one = by(id);
      if (!one) return 404;
      const revoked = ca.revoked().includes(serialOf(one.pem));
      return {
        name: `${at.slice(4)}/${id}`,
        pemCertificate: one.pem,
        pemCertificateChain: [middle, ca.root()],
        ...(revoked && { revocationDetails: { revocationState: "KEY_COMPROMISE" } }),
      };
    };
    return {
      ...ca,
      ...{ service: "gcp-cas", settings: { location: "europe-west1", pool: "web" }, connection: google.connection },
      refuse: undefined as never,
      choices: { location: "europe-west1", pool: "web" },
      routes: {
        ...google.routes,
        "privateca.googleapis.com": answers(
          {
            [`GET ${base}`]: () => ({ locations: [{ locationId: "europe-west1" }] }),
            [`GET ${base}/europe-west1/caPools`]: () => ({
              caPools: [{ name: `${base.slice(4)}/europe-west1/caPools/web` }],
            }),
            [`POST ${at}`]: ({ query, body }) => {
              const id = query.get("certificateId") ?? "";
              if (!/^[a-zA-Z0-9_-]{1,63}$/.test(id) || !/^\d+s$/.test(body.lifetime)) return 400;
              if (by(id)) return no(409, { error: { status: "ALREADY_EXISTS" } });
              ca.order(body.pemCsr, Number.parseInt(body.lifetime, 10) / 86_400, { id });
              return show(id);
            },
            [`POST ${at}/{id}`]: ({ params, body }) => {
              const [id, action] = params.id!.split(":") as [string, string];
              if (action !== "revoke" || !/^[A-Z_]+$/.test(body.reason) || !by(id)) return 404;
              return ca.revoke(serialOf(by(id)!.pem))
                ? show(id)
                : no(400, { error: { status: "FAILED_PRECONDITION" } });
            },
            [`GET ${at}/{id}`]: ({ params }) => show(params.id!),
          },
          withToken(google.token),
        ),
      },
      isWrite: (request) => request.method === "POST" && !request.url.includes("oauth2"),
    };
  },

  async digicert(dns: DnsServer): Promise<AuthorityStand> {
    const { all, by, chain, middle, ...ca } = await house("DigiCert");
    const words = new Map<string, string>();
    const namesOf = (one: Order) => [...new Set(readCertificate(one.pem).names.map((name) => name.replace("*.", "")))];
    const good = (one: Order) =>
      namesOf(one).every((name) => dns.get(`_dnsauth.${name}`, "TXT").includes(words.get(name) ?? "-"));
    const domains = (one: Order) => namesOf(one).map((name, i) => ({ id: Number(one.id) * 10 + i, name }));
    const checked = new Set<string>();
    return {
      ...ca,
      ...{ service: "digicert", settings: { product: "ssl_basic", organization: "7" } },
      connection: ["digicert", { apiKey: "dc-key" }],
      choices: { product: "ssl_basic", organization: "7" },
      routes: {
        "www.digicert.com": answers(
          {
            "GET /services/v2/user/me": () => ({ account: { name: "Shop Inc" } }),
            "GET /services/v2/product": () => ({
              products: [
                { name_id: "ssl_basic", name: "Basic OV" },
                { name_id: "code_signing", name: "Code Signing" },
              ],
            }),
            "GET /services/v2/organization": () => ({ organizations: [{ id: 7, name: "Shop Inc" }] }),
            "POST /services/v2/order/certificate/ssl_basic": ({ body }) => {
              const { certificate, organization, order_validity, dcv_method, alternative_order_id } = body;
              if (organization.id !== 7 || dcv_method !== "dns-txt-token" || !certificate.dns_names.length)
                return no(400, { errors: [{ code: "invalid" }] });
              const one = ca.order(certificate.csr, order_validity.days, { token: alternative_order_id });
              for (const { name } of domains(one)) words.set(name, crypto.randomUUID());
              return no(201, {
                id: Number(one.id),
                domains: domains(one).map((domain) => ({ ...domain, dcv_token: { token: words.get(domain.name) } })),
              });
            },
            "GET /services/v2/order/alternate/{token}": ({ params }) => {
              const found = all.filter(({ token }) => token === params.token);
              return found.length ? { orders: found.map(({ id }) => ({ order_id: Number(id) })) } : 404;
            },
            "GET /services/v2/order/certificate/{id}": ({ params }) => {
              const one = by(params.id)!;
              const status = one.refused ? "rejected" : checked.has(one.id) ? "issued" : "pending";
              return {
                ...{ id: Number(one.id), domains: domains(one) },
                status: ca.revoked().includes(serialOf(one.pem)) ? "revoked" : status,
                certificate: { id: Number(one.id) + 5000 },
              };
            },
            "POST /services/v2/domain/{id}/dcv/token": ({ params }) => {
              const domain = all.flatMap(domains).find(({ id }) => `${id}` === params.id)!;
              words.set(domain.name, crypto.randomUUID());
              return no(201, { token: words.get(domain.name)!, status: "pending" });
            },
            "PUT /services/v2/order/certificate/{id}/check-dcv": ({ params }) => {
              if (!good(by(params.id)!)) return no(400, { errors: [{ code: "dcv_not_found" }] });
              checked.add(params.id!);
              return {};
            },
            "GET /services/v2/certificate/{id}/download/format/pem_all": ({ params }) =>
              `${by(`${Number(params.id) - 5000}`)!.pem}\n${chain}`,
            "PUT /services/v2/certificate/{id}/revoke": ({ params, body }) => {
              if (!body.skip_approval || !reasons.includes(body.revocation_reason)) return 400;
              return ca.revoke(serialOf(by(`${Number(params.id) - 5000}`)!.pem))
                ? undefined
                : no(400, { errors: [{ code: "certificate_already_revoked" }] });
            },
          },
          withToken("dc-key", "x-dc-devkey", ""),
        ),
      },
      // What matters is that nothing is ordered or revoked twice.
      isWrite: ({ method, url }) => /\/order\/certificate\/ssl_basic$|\/revoke$/.test(url) && method !== "GET",
    };
  },

  async sectigo(): Promise<AuthorityStand> {
    const { all, by, chain, middle, ...ca } = await house("Sectigo");
    const at = "/api/ssl/v3";
    const show = (one: Order) => ({
      ...{ sslId: Number(one.id), commonName: readCertificate(one.pem).names[0], comments: one.token },
      status: ca.revoked().includes(serialOf(one.pem))
        ? "Revoked"
        : one.refused
          ? "Declined"
          : one.looks++
            ? "Issued"
            : "Applied",
    });
    return {
      ...ca,
      ...{ service: "sectigo", settings: { organization: "31", profile: "42" } },
      connection: ["sectigo", { clientId: "robot", clientSecret: "sectigo-secret" }],
      choices: { organization: "31", profile: "42" },
      routes: {
        "auth.sso.sectigo.com": async (request) => {
          const form = new URLSearchParams(await request.text());
          return form.get("client_secret") === "sectigo-secret" && form.get("grant_type") === "client_credentials"
            ? Response.json({ access_token: "sectigo-token", expires_in: 300 })
            : no(401, { error: "invalid_client" });
        },
        "admin.enterprise.sectigo.com": answers(
          {
            [`GET ${at}/types`]: () => [{ id: 42, name: "Public OV", terms: [90, 198] }],
            "GET /api/organization/v1": () => [{ id: 31, name: "Shop Inc" }],
            [`POST ${at}/enroll`]: ({ body }) =>
              body.orgId === 31 && body.certType === 42 && body.subjAltNames
                ? { sslId: Number(ca.order(body.csr, body.term, { token: body.comments }).id), renewId: "r" }
                : no(400, { code: -16 }),
            [`GET ${at}`]: ({ query }) => {
              const wanted = /^commonName=(.*)$/.exec(query.get("filter") ?? "")?.[1];
              return all.map(show).filter(({ commonName }) => commonName === wanted);
            },
            [`GET ${at}/{id}`]: ({ params }) => show(by(params.id)!),
            [`GET ${at}/collect/{id}`]: ({ query, params }) =>
              query.get("format") === "x509" ? `${by(params.id)!.pem}${chain}` : 400,
            [`POST ${at}/revoke/{id}`]: ({ params, body }) =>
              /^[01345]$/.test(body.reasonCode) && ca.revoke(serialOf(by(params.id)!.pem))
                ? undefined
                : no(400, { code: -102 }),
          },
          withToken("sectigo-token"),
        ),
      },
      isWrite: ({ url }) => /\/enroll$|\/revoke\//.test(url),
    };
  },

  async venafi(): Promise<AuthorityStand> {
    const { all, by, chain, middle, ...ca } = await house("Venafi");
    const [application, template] = ["app-1", "template-1"];
    const at = "/outagedetection/v1";
    const made = new Map<string, string>();
    const show = (one: Order) => ({
      ...{
        id: one.id,
        certificateSigningRequest: one.csr,
        creationDate: made.get(one.id)!,
        applicationId: application,
      },
      status: ca.revoked().includes(serialOf(one.pem))
        ? "REVOKED"
        : one.refused
          ? "REJECTED"
          : one.looks++
            ? "ISSUED"
            : "REQUESTED",
      ...(one.refused && { errorInformation: { message: "The policy does not allow it" } }),
      certificateIds: [`c${one.id}`],
    });
    return {
      ...ca,
      ...{ service: "venafi", settings: { application, template } },
      connection: ["venafi", { apiKey: "venafi-key" }],
      choices: { application, template },
      routes: {
        "api.venafi.cloud": answers(
          {
            "GET /v1/useraccounts": () => ({ user: { username: "ada@example.com" }, company: { name: "Shop Inc" } }),
            [`GET ${at}/applications`]: () => ({ applications: [{ id: application, name: "Web" }] }),
            [`GET ${at}/applications/app-1`]: () => ({ certificateIssuingTemplateAliasIdMap: { Default: template } }),
            "GET /v1/certificateissuingtemplates": () => ({
              certificateIssuingTemplates: [
                { id: template, name: "Default" },
                { id: "template-2", name: "Not for this one" },
              ],
            }),
            [`POST ${at}/certificaterequests`]: ({ body }) => {
              const days = /^P(\d+)D$/.exec(body.validityPeriod)?.[1];
              if (body.isVaaSGenerated !== false || !days || body.applicationId !== application) return 400;
              // What comes back is the same request, written with other line ends.
              const one = ca.order(body.certificateSigningRequest, Number(days));
              one.csr = one.csr!.replaceAll("\n", "\r\n");
              made.set(one.id, new Date().toISOString());
              return no(201, { certificateRequests: [show(one)] });
            },
            [`GET ${at}/certificaterequests/{id}`]: ({ params }) => show(by(params.id)!),
            [`POST ${at}/certificaterequestssearch`]: ({ body }) => {
              const { pageNumber, pageSize } = body.paging;
              const rows = [...all].reverse().slice(pageNumber * pageSize, (pageNumber + 1) * pageSize);
              return { count: all.length, certificateRequests: rows.map(show) };
            },
            [`GET ${at}/certificates/{id}/contents`]: ({ params }) => `${by(params.id!.slice(1))!.pem}${chain}`,
            "POST /graphql": ({ body }) => {
              const { fingerprint, reason } = body.variables;
              const one = all.find(
                ({ pem }) => createHash("sha1").update(bytesOf(pem)).digest("hex").toUpperCase() === fingerprint,
              );
              return one && /^[A-Z_]+$/.test(reason) && ca.revoke(serialOf(one.pem))
                ? { data: { revokeCertificate: { id: one.id } } }
                : { errors: [{ message: "It cannot be revoked", extensions: { code: "BAD_REQUEST" } }] };
            },
          },
          withToken("venafi-key", "tppl-api-key", ""),
        ),
      },
      isWrite: ({ url, method }) => /certificaterequests$|graphql$/.test(url) && method === "POST",
    };
  },

  /** The scripts really run, in PowerShell. Only the objects of Windows that they ask are played here. */
  async adcs(): Promise<AuthorityStand> {
    const { all, by, chain, middle, ...ca } = await house("Windows");
    const config = "ca.example.com\\Shop CA";
    const say = (one: Order) => {
      const state = one.refused ? 2 : one.looks++ ? 3 : 5;
      return {
        id: Number(one.id),
        state,
        says: one.refused ? "Denied by Policy Module" : "Taken Under Submission",
        chain: [one.pem, middle, ca.root()].map(plain),
      };
    };
    const objects = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const [action, ...given] = (await request.json()) as string[];
        if (action === "submit") {
          const [flags, csr, attributes, at] = given as [string, string, string, string];
          const template = /^CertificateTemplate:(.+)\nhirz:(\w+)$/.exec(attributes);
          if (flags !== "257" || at !== config || template?.[1] !== "WebServer") return no(500);
          return Response.json(
            say(ca.order(pemOf("CERTIFICATE REQUEST", Buffer.from(csr, "base64")), 365, { token: template[2]! })),
          );
        }
        if (action === "retrieve") return Response.json(say(by(given[0])!));
        if (action === "view")
          return Response.json(
            all.map(({ id, token }) => ({ id, attributes: `CertificateTemplate:WebServer\nhirz:${token}` })),
          );
        if (action === "revoke") {
          // Doing it again only changes the reason.
          ca.revoke(given[1]!.toLowerCase());
          return Response.json({});
        }
        return no(404);
      },
    });
    const box = (
      await $`docker run -d --rm --network host --entrypoint sleep mcr.microsoft.com/powershell:7.5-ubuntu-24.04 1200`
        .quiet()
        .text()
    ).trim();
    const shells = new Map<string, { script: string; input: string }>();
    const run = async ({ script, input }: { script: string; input: string }) => {
      if (script.includes("MachineName")) return ["CA\\Administrator\r\n", "", 0] as const;
      const text = windowsObjects(objects.port!, config) + script;
      const done =
        await $`docker exec -i ${box} pwsh -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(text, "utf16le").toString("base64")} < ${new Response(input)}`
          .quiet()
          .nothrow();
      return [done.stdout.toString(), done.stderr.toString(), done.exitCode] as const;
    };
    const soap = (body: string) => new Response(`<s:Envelope><s:Body>${body}</s:Body></s:Envelope>`);
    const route: Route = async (request) => {
      if (request.headers.get("authorization") !== `Basic ${btoa("Administrator:boss-password")}`)
        return new Response("", { status: 401 });
      const xml = await request.text();
      const action = /Action[^>]*>([^<]+)</.exec(xml)![1]!.split("/").at(-1);
      const id = /Name="ShellId">([^<]+)</.exec(xml)?.[1] ?? "";
      if (action === "Create") {
        const made = crypto.randomUUID();
        shells.set(made, { script: "", input: "" });
        return soap(`<w:Selector Name="ShellId">${made}</w:Selector>`);
      }
      const shell = shells.get(id)!;
      if (action === "Command") {
        shell.script = Buffer.from(/-EncodedCommand (\S+?)</.exec(xml)![1]!, "base64").toString("utf16le");
        return soap("<rsp:CommandId>one</rsp:CommandId>");
      }
      if (action === "Send") shell.input = Buffer.from(/<r:Stream[^>]*>([^<]*)</.exec(xml)![1]!, "base64").toString();
      if (action === "Receive") {
        const [out, bad, code] = await run(shell);
        const stream = (name: string, text: string) =>
          `<rsp:Stream Name="${name}" CommandId="one">${Buffer.from(text).toString("base64")}</rsp:Stream>`;
        return soap(
          `${stream("stdout", out)}${stream("stderr", bad)}<rsp:CommandState State="x/CommandState/Done"><rsp:ExitCode>${code}</rsp:ExitCode></rsp:CommandState>`,
        );
      }
      return soap("");
    };
    return {
      ...ca,
      ...{ service: "adcs", settings: { authority: config, template: "WebServer" } },
      connection: ["winrm", { url: "https://ca.example.com:5986", user: "Administrator", password: "boss-password" }],
      choices: { authority: config, template: "WebServer" },
      routes: { "ca.example.com:5986": route },
      // The answer that says how it went is the one that gets lost.
      isWrite: (_, body) => /Receive</.test(body) || /shell\/Receive/.test(body),
      stop: async () => {
        objects.stop(true);
        await $`docker rm -f ${box}`.quiet().nothrow();
      },
    };
  },
} satisfies Partial<Record<CertificateServiceKind, (dns: DnsServer) => Promise<AuthorityStand>>>;

/** What Windows gives a script for its authorities, with the same methods and the same numbers. */
const windowsObjects = (port: number, config: string) => `
function Ask { param([string[]]$words) Invoke-RestMethod -Method Post -Uri http://127.0.0.1:${port}/ -Body (ConvertTo-Json -Compress $words) -ContentType application/json }
function New-Object { param([string]$ComObject,[Parameter(Position=0)][string]$TypeName)
  if($TypeName){ return ,[Activator]::CreateInstance([type]$TypeName) }
  $o=[pscustomobject]@{said=$null;rows=@();at=-1}
  $add={param($n,$b) $o|Add-Member -MemberType ScriptMethod -Name $n -Value $b}
  switch($ComObject){
    'CertificateAuthority.Request' {
      &$add Submit {$this.said=Ask submit,([string]$args[0]),$args[1],$args[2],$args[3];[int]$this.said.state}
      &$add RetrievePending {$this.said=Ask retrieve,([string]$args[0]),$args[1];[int]$this.said.state}
      &$add GetRequestId {[int]$this.said.id}
      &$add GetDispositionMessage {$this.said.says}
      &$add GetCertificate {if($args[0] -ne 0x101){throw 'flags'};$c=[Security.Cryptography.X509Certificates.X509Certificate2Collection]::new();$this.said.chain|%{[void]$c.Add([Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($_)))};[Convert]::ToBase64String($c.Export('Pkcs7'))}
    }
    'CertificateAuthority.View' {
      &$add OpenConnection {if($args[0] -ne '${config}'){throw 'config'}}
      &$add SetResultColumnCount {}; &$add SetResultColumn {}
      &$add GetColumnIndex {if($args[0] -ne 0){throw 'schema'};@('RequestID','Request.RequestAttributes','Request.SubmittedWhen').IndexOf($args[1])}
      &$add SetRestriction {if($args[0] -ne 2 -or $args[1] -ne 8 -or $args[3] -isnot [datetime]){throw 'restriction'}}
      &$add OpenView {$this.rows=@(Ask view|%{$_});$this}
      &$add Next {$this.at++;if($this.at -ge $this.rows.Count){-1}else{$this.at}}
      &$add EnumCertViewColumn {$row=$this.rows[$this.at];$c=[pscustomobject]@{row=$row;i=-1};$c|Add-Member ScriptMethod Next {$this.i++;$this.i};$c|Add-Member ScriptMethod GetValue {if($this.i -eq 0){[int]$this.row.id}else{$this.row.attributes}};$c}
    }
    'CertificateAuthority.Admin' {
      &$add RevokeCertificate {[void](Ask revoke,$args[0],$args[1],([string]$args[2]))}
      &$add GetCAProperty {if(($args[1..4] -join ',') -ne '29,0,4,0'){throw 'property'};"WebServer\`n1.3.6.1.4.1.311.21.8.1\`nUser\`n1.3.6.1.4.1.311.21.8.2\`n"}
    }
    'CertificateAuthority.Config' {
      &$add Reset {0}; &$add Next {-1}; &$add GetField {'${config}'}
    }
  }
  $o
}
`;

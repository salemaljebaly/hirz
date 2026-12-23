import type { ConnectionKind } from "@hirz/contracts";
import type { Route } from "../clouds";
import type { DnsServer } from "../dns";
import { googleAccount } from "./google-account";
import { answers, withToken } from "./stand-in";

/** A service that keeps the records of `example.com`. Whatever is written there shows in the name server. */
export type ZoneStand = {
  connection: [ConnectionKind, Record<string, unknown>];
  routes: Record<string, Route>;
};
type Type = "TXT" | "CNAME";
const zone = "example.com";
const plain = (value: string) => value.replace(/^"|"$/g, "").replace(/\.$/, "");
const no = (status: number, body: object = {}) => Response.json(body, { status });

export const zoneStands: Record<string, (dns: DnsServer) => ZoneStand> = {
  cloudflare(dns) {
    const rows = new Map<string, { id: string; name: string; type: Type; content: string }>();
    const show = () => {
      for (const type of ["TXT", "CNAME"] as const)
        for (const name of new Set([...rows.values()].map((row) => row.name)))
          dns.set(
            name,
            type,
            [...rows.values()]
              .filter((row) => row.name === name && row.type === type)
              .map(({ content }) => plain(content)),
          );
    };
    const drop = (id: string) => {
      const row = rows.get(id);
      if (!row) return no(404);
      rows.delete(id);
      dns.set(row.name, row.type, []);
      show();
      return { result: { id } };
    };
    const put = (id: string, { name, type, content }: { name: string; type: Type; content: string }) => {
      // Two that say the same are not allowed, and neither is an alias beside something else.
      const same = [...rows.values()].some((row) => row.id !== id && row.name === name && row.content === content);
      if (same || !name.endsWith(zone)) return no(400, { errors: [{ code: 81058 }] });
      rows.set(id, { id, name, type, content });
      show();
      return { result: rows.get(id) };
    };
    return {
      connection: ["cloudflare", { token: "cf-token", account: "a1" }],
      routes: {
        "api.cloudflare.com": answers(
          {
            "GET /client/v4/accounts/a1/tokens/verify": () => ({ result: { status: "active" } }),
            "GET /client/v4/accounts/a1": () => ({ result: { name: "Shop" } }),
            "GET /client/v4/zones": ({ query }) => ({
              result: query.get("name") === zone ? [{ id: "z1", name: zone }] : [],
            }),
            "GET /client/v4/zones/z1/dns_records": ({ query }) => ({
              result: [...rows.values()].filter(
                (row) => row.name === query.get("name") && row.type === query.get("type"),
              ),
            }),
            "POST /client/v4/zones/z1/dns_records": ({ body }) => put(crypto.randomUUID(), body),
            "PUT /client/v4/zones/z1/dns_records/{id}": ({ params, body }) => put(params.id!, body),
            "DELETE /client/v4/zones/z1/dns_records/{id}": ({ params }) => drop(params.id!),
          },
          withToken("cf-token"),
        ),
      },
    };
  },
  aws(dns) {
    const ttl = 60;
    const base = "/2013-04-01/hostedzone";
    const xml = (inner: string) => new Response(`<?xml version="1.0"?><R>${inner}</R>`);
    const refuse = (code: string) => new Response(`<E><Error><Code>${code}</Code></Error></E>`, { status: 400 });
    const shown = (name: string, id: string, hidden: boolean) =>
      `<HostedZone><Id>/hostedzone/${id}</Id><Name>${name}.</Name><Config><PrivateZone>${hidden}</PrivateZone></Config></HostedZone>`;
    return {
      connection: ["aws", { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", region: "eu-west-1" }],
      routes: {
        "sts.eu-west-1.amazonaws.com": answers({ "POST /": () => "<R><Arn>arn:aws:iam::1:user/ada</Arn></R>" }),
        "route53.amazonaws.com": answers(
          {
            "GET /2013-04-01/hostedzonesbyname": ({ query }) =>
              xml(
                `<HostedZones>${query.get("dnsname") === zone ? shown(zone, "ZP", true) + shown(zone, "Z1", false) : ""}${shown("example.net", "Z2", false)}</HostedZones>`,
              ),
            [`GET ${base}/Z1/rrset`]: ({ query }) => {
              const [name, type] = [query.get("name")!, query.get("type") as Type];
              const values = dns.get(name, type);
              // Without that name it answers with the next one in the alphabet.
              const [at, all] = values.length ? [name, values] : ["zz.example.com", ["else"]];
              const lines = all
                .map((one) => `<ResourceRecord><Value>&quot;${one}&quot;</Value></ResourceRecord>`)
                .join("");
              return xml(
                `<ResourceRecordSet><Name>${at}.</Name><Type>${type}</Type><TTL>${ttl}</TTL><ResourceRecords>${lines}</ResourceRecords></ResourceRecordSet>`,
              );
            },
            [`POST ${base}/Z1/rrset`]: ({ text }) => {
              const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)![1]!;
              const [name, type] = [field("Name"), field("Type") as Type];
              const values = [...text.matchAll(/<Value>([^<]*)<\/Value>/g)].map(([, one]) => one!);
              if (type === "TXT" && !values.every((one) => /^".+"$/.test(one))) return refuse("InvalidChangeBatch");
              const now = dns.get(name, type);
              if (field("Action") === "DELETE") {
                if (values.map(plain).join() !== now.join()) return refuse("InvalidChangeBatch");
                dns.set(name, type, []);
              } else dns.set(name, type, values.map(plain));
              return xml("<ChangeInfo><Id>/change/C1</Id></ChangeInfo>");
            },
          },
          // Route 53 is one service for all regions, and is signed for as if it were in the first.
          {
            allowed: (request) => /\/us-east-1\/route53\/aws4_request/.test(request.headers.get("authorization") ?? ""),
          },
        ),
      },
    };
  },
  "google-cloud"(dns) {
    const google = googleAccount();
    const base = "/dns/v1/projects/shop-1/managedZones";
    const shown = (name: string, type: Type) => {
      const values = dns.get(name.replace(/\.$/, ""), type);
      return values.length
        ? { name, type, ttl: 60, rrdatas: values.map((one) => (type === "TXT" ? `"${one}"` : `${one}.`)) }
        : 404;
    };
    const write = (name: string, type: Type, { rrdatas }: { rrdatas: string[] }) => {
      if (!name.endsWith(".") || (type === "TXT" && !rrdatas.every((one) => one.startsWith('"')))) return 400;
      dns.set(name.replace(/\.$/, ""), type, rrdatas.map(plain));
      return shown(name, type);
    };
    return {
      connection: google.connection,
      routes: {
        ...google.routes,
        "dns.googleapis.com": answers(
          {
            [`GET ${base}`]: ({ query }) => ({
              managedZones:
                query.get("dnsName") === `${zone}.`
                  ? [
                      { name: "inside", visibility: "private" },
                      { name: "shop", visibility: "public" },
                    ]
                  : [],
            }),
            [`GET ${base}/shop/rrsets/{name}/{type}`]: ({ params }) => shown(params.name!, params.type as Type),
            [`POST ${base}/shop/rrsets`]: ({ body }) =>
              shown(body.name, body.type) === 404 ? write(body.name, body.type, body) : 409,
            [`PATCH ${base}/shop/rrsets/{name}/{type}`]: ({ params, body }) =>
              write(params.name!, params.type as Type, body),
            [`DELETE ${base}/shop/rrsets/{name}/{type}`]: ({ params }) => {
              dns.set(params.name!.replace(/\.$/, ""), params.type as Type, []);
              return {};
            },
          },
          withToken(google.token),
        ),
      },
    };
  },
  azure(dns) {
    const at = "/subscriptions/s1/resourceGroups/net/providers/Microsoft.Network/dnszones";
    let version = 1;
    const full = (short: string) => (short === "@" ? zone : `${short}.${zone}`);
    const show = (type: Type, short: string) => {
      const values = dns.get(full(short), type);
      const properties =
        type === "TXT"
          ? { TXTRecords: values.map((one) => ({ value: [one] })) }
          : { CNAMERecord: { cname: values[0] } };
      return values.length ? { etag: `v${version}`, properties } : 404;
    };
    const mayWrite = (request: Request, there: boolean) =>
      there ? request.headers.get("if-match") === `v${version}` : request.headers.get("if-none-match") === "*";
    return {
      connection: [
        "azure",
        { tenantId: "11111111-1111-4111-8111-111111111111", clientId: "app-1", clientSecret: "azure-secret" },
      ],
      routes: {
        "login.microsoftonline.com": () => Response.json({ access_token: "azure-token", expires_in: 3600 }),
        "management.azure.com": answers(
          {
            "GET /subscriptions": () => ({ value: [{ subscriptionId: "s1" }] }),
            "GET /subscriptions/s1/providers/Microsoft.Network/dnszones": () => ({
              value: [{ id: `${at}/${zone}`, name: zone }],
            }),
            [`GET ${at}/${zone}/{type}/{name}`]: ({ params }) => show(params.type as Type, params.name!),
            [`PUT ${at}/${zone}/{type}/{name}`]: ({ params, body, request }) => {
              const [type, short] = [params.type as Type, params.name!];
              if (!mayWrite(request, show(type, short) !== 404)) return 412;
              version++;
              const { TXTRecords, CNAMERecord } = body.properties;
              dns.set(
                full(short),
                type,
                type === "TXT" ? TXTRecords.map((one: { value: string[] }) => one.value.join("")) : [CNAMERecord.cname],
              );
              return show(type, short);
            },
            [`DELETE ${at}/${zone}/{type}/{name}`]: ({ params, request }) => {
              if (!mayWrite(request, true)) return 412;
              dns.set(full(params.name!), params.type as Type, []);
              return undefined;
            },
          },
          withToken("azure-token"),
        ),
      },
    };
  },
  "digital-ocean"(dns) {
    const rows = new Map<number, { id: number; type: Type; name: string; data: string }>();
    let count = 0;
    const full = (short: string) => (short === "@" ? zone : `${short}.${zone}`);
    const show = (name: string, type: Type) =>
      dns.set(
        full(name),
        type,
        [...rows.values()].filter((row) => row.name === name && row.type === type).map(({ data }) => data),
      );
    return {
      connection: ["digital-ocean", { token: "do-token" }],
      routes: {
        "api.digitalocean.com": answers(
          {
            "GET /v2/account": () => ({ account: { email: "ada@example.com" } }),
            "GET /v2/domains/{name}": ({ params }) => (params.name === zone ? { domain: { name: zone } } : 404),
            [`GET /v2/domains/${zone}/records`]: ({ query }) => ({
              domain_records: [...rows.values()].filter(
                (row) => full(row.name) === query.get("name") && row.type === query.get("type"),
              ),
            }),
            [`POST /v2/domains/${zone}/records`]: ({ body: { type, name, data } }) => {
              if (type === "CNAME" && !data.endsWith(".")) return 422;
              const row = { id: ++count, type, name, data: data.replace(/\.$/, "") };
              rows.set(row.id, row);
              show(name, type);
              return { domain_record: row };
            },
            [`DELETE /v2/domains/${zone}/records/{id}`]: ({ params }) => {
              const row = rows.get(Number(params.id));
              if (!row) return 404;
              rows.delete(row.id);
              show(row.name, row.type);
              return undefined;
            },
          },
          withToken("do-token"),
        ),
      },
    };
  },
};

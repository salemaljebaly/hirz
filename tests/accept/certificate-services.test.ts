import { afterAll, beforeAll, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { belongs, newPair, readCertificate, writeRequest } from "@hirz/certificates";
import { type CertificateServiceKind, contract } from "@hirz/contracts";
import { certificates as certificateRows, certificateVersions } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import { runOrder } from "../../apps/api/src/modules/certificates/orders";
import { openssl, pems } from "../support/certificates";
import { type DnsServer, dnsServer } from "../support/dns";
import { pebble } from "../support/pebble";
import { scratch } from "../support/scratch";
import { refused as failed } from "../support/server";
import { type AuthorityStand, authorityStands } from "../support/services/authorities";
import { zoneStands } from "../support/services/dns-zones";
import { type SyncBench, syncBench } from "../support/syncs";

const { authorities, certificateProfiles, certificates, connections, events } = contract;
let bench: SyncBench;
let dns: DnsServer;
let at: { project: string };
const ends: (() => unknown)[] = [];
beforeAll(async () => {
  [bench, dns] = await Promise.all([syncBench(), dnsServer()]);
  Object.assign(bench.server.config, { HIRZ_NAME_SERVERS: [dns.address] });
  at = { project: bench.project };
}, 60_000);
afterAll(async () => {
  for (const end of ends) await end();
  dns.stop();
  await bench.server.stop();
}, 60_000);

const refused = async (work: Promise<unknown>) => (await failed(work)).code;
const system = () => bench.server.services.system;
const get = (certificate: string) => bench.boss.call(certificates.get, { ...at, certificate });
/** Everything that is due, as the worker does it. The waits between two looks are left out. */
async function work(id: string) {
  await system()
    .update(certificateVersions)
    .set({ tryAt: sql`now()` })
    .where(sql`certificate_id = ${id} and try_at is not null`);
  const open = await system()
    .select()
    .from(certificateVersions)
    .where(sql`certificate_id = ${id} and try_at is not null`);
  for (const { version } of open) await runOrder(bench.server.services, { id, version });
  return get(id);
}
/** Until it is here. Some authorities let a person look at it first. */
async function arrived(id: string) {
  let now = await work(id);
  for (let i = 0; i < 3 && now.versions[0]!.state === "ordering"; i++) now = await work(id);
  return now;
}
const filesOf = (certificate: string, version?: number) =>
  bench.boss.call(certificates.files, { ...at, certificate, body: { version } });
const kinds = async (id: string) =>
  (await bench.boss.call(events.list, { ...at, query: { limit: 200 } })).items
    .filter(({ data }) => (data as { id?: string }).id === id)
    .map(({ kind }) => kind);

let cloudflare: string | undefined;
/** The connection that writes the records of the test. */
async function writer() {
  const stand = zoneStands.cloudflare!(dns);
  if (!cloudflare) {
    Object.assign(bench.road.routes, stand.routes);
    cloudflare = (await bench.connect(stand)).id;
  }
  return cloudflare;
}
let count = 0;
type Stand = Pick<AuthorityStand, "service" | "settings" | "routes" | "connection" | "isWrite">;
/** The authority as somebody sets it up: a connection, what there is to choose from, and where the names are kept. */
async function connected(stand: Stand, byHand = false) {
  const { boss, road } = bench;
  road.use(stand);
  const connection = await bench.connect(stand);
  const facts = ["lets-encrypt", "acme", "zerossl", "godaddy", "digicert", "aws-acm"].includes(stand.service);
  const made = await boss.call(authorities.connect, {
    ...at,
    body: {
      name: `${stand.service} ${++count}`,
      service: stand.service,
      connection: connection.id,
      settings: stand.settings,
      dns: facts && !byHand ? await writer() : null,
      profile: `${stand.service}-${count}`,
    },
  });
  road.writes = [];
  return { connection, authority: made.authority, profile: made.profile! };
}

/** Issue, renew and revoke, each of them also with an answer that never arrives. */
async function story(stand: AuthorityStand) {
  const { boss, road } = bench;
  const { connection, authority, profile } = await connected(stand);
  expect(authority).toMatchObject({
    kind: "service",
    state: "on",
    service: { kind: stand.service, settings: stand.settings },
  });
  const chosen: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(stand.choices ?? {})) {
    const { items } = await boss.call(authorities.choices, {
      ...at,
      connection: connection.id,
      body: { kind: stand.service, field, settings: chosen },
    });
    expect(items).toEqual([{ value, label: expect.any(String) }].concat(items.slice(1)));
    expect(items.map((one) => one.value)).not.toContain("template-2");
    chosen[field] = value;
  }

  const host = `${stand.service}.example.com`;
  const names = [host, `www.${host}`];
  const { certificate } = await boss.call(certificates.create, { ...at, body: { profile: profile.name, names } });
  const { id } = certificate!;
  expect(certificate).toMatchObject({ state: "ordering", version: 0, versions: [{ version: 1, state: "ordering" }] });
  // Nobody was asked while the request of the person was still running.
  expect(stand.placed()).toBe(0);
  const first = await arrived(id);
  expect(first.problem).toBeNull();
  expect(first).toMatchObject({ version: 1, versions: [{ state: "on", problem: null, records: [] }] });
  expect(["good", "ending"]).toContain(first.state);
  expect(first.nextTryAt).not.toBeNull();
  expect(stand.placed()).toBe(1);
  const files = await filesOf(id);
  expect(belongs(files.key!, files.certificate)).toBe(true);
  expect(readCertificate(files.certificate).names.sort()).toEqual([...names].sort());
  // Public ones leave out the root, because everybody has it.
  expect(files.root ?? stand.root()).toBe(stand.root());
  expect(pems(files.chain)).toHaveLength(1);
  expect(await openssl({ certificate: files.certificate, chain: files.chain + stand.root() })).toBe("OK");
  // What had to stand in DNS is gone again, but for what the authority looks at later.
  expect([...dns.records.keys()].filter((name) => /TXT .*(_acme|_dnsauth)/.test(name))).toEqual([]);

  // The time has come, and the answer to the new order gets lost.
  await system()
    .update(certificateRows)
    .set({ nextTryAt: new Date(0) })
    .where(eq(certificateRows.id, id));
  await dueCertificates(bench.server.services);
  road.trouble = "lost";
  const lost = await work(id);
  expect(road.trouble as string).toBe("none");
  expect(lost).toMatchObject({
    version: 1,
    versions: [{ version: 2, state: "ordering", problem: expect.any(String) }, { state: "on" }],
  });
  expect(stand.placed()).toBe(2);
  const second = await arrived(id);
  expect(second.versions[0]!.problem).toBeNull();
  expect(second).toMatchObject({ version: 2, versions: [{ state: "on" }, { state: "on" }] });
  expect(stand.placed()).toBe(2);
  expect((await filesOf(id)).key).not.toBe(files.key);

  // It is taken back there as well, and an answer that gets lost changes nothing about that.
  road.trouble = "lost";
  const back = await boss.call(certificates.revoke, { ...at, certificate: id, body: { reason: "keyCompromise" } });
  expect(back).toMatchObject({ state: "revoked", versions: [{ state: "revoked" }, { state: "revoked" }] });
  expect(await refused(boss.call(certificates.delete, { ...at, certificate: id }))).toBe("in_use");
  await work(id);
  await work(id);
  const serials = second.versions.map(({ serial }) => serial!);
  expect([...(await stand.revoked())].sort()).toEqual(serials.sort());
  expect((await get(id)).versions.map(({ problem }) => problem)).toEqual([null, null]);
  expect(await kinds(id)).toEqual(["certificate.issued", "certificate.renewed", "certificate.revoked"]);
  await boss.call(certificates.delete, { ...at, certificate: id });

  // A credential that does not work any more loses no order. Once it is fixed, it goes on.
  road.trouble = "denied";
  const placed = stand.placed();
  const waits = (await boss.call(certificates.create, { ...at, body: { profile: profile.name, names: [host] } }))
    .certificate!;
  expect((await work(waits.id)).versions[0]!.problem).toContain("credential");
  expect(stand.placed()).toBe(placed);
  road.trouble = "none";
  await boss.call(connections.update, {
    params: undefined,
    connection: connection.id,
    body: { settings: stand.connection[1] },
  } as never);
  expect(await arrived(waits.id)).toMatchObject({ version: 1 });
  expect(stand.placed()).toBe(placed + 1);

  // What the authority refuses is told, and a person can try again.
  if (stand.refuse) {
    stand.refuse();
    const no = (await boss.call(certificates.create, { ...at, body: { profile: profile.name, names: [`no.${host}`] } }))
      .certificate!;
    const left = await work(no.id);
    expect(left).toMatchObject({ state: "failed", problem: expect.any(String), versions: [{ state: "failed" }] });
    expect(await kinds(no.id)).toEqual(["certificate.failed"]);
    await boss.call(certificates.renew, { ...at, certificate: no.id, body: {} });
    expect(await arrived(no.id)).toMatchObject({
      version: 2,
      problem: null,
      versions: [{ state: "on" }, { state: "failed" }],
    });
  }
  return { authority, profile, connection };
}

for (const [kind, make] of Object.entries(authorityStands))
  test(`${kind}: issue, renew and revoke, and a lost answer never orders twice`, async () => {
    const stand = await make(dns);
    if (stand.stop) ends.push(stand.stop);
    await story(stand);
  }, 120_000);

// ---- Those that speak ACME, against the test server of Let's Encrypt ----

const key = "zWNDZM6eQGHWpSRTPal5eIUYFTu7EajVIoguysqZ9wG44nMEtx3MUAsUDkMTQ12W";
type Pebble = Awaited<ReturnType<typeof pebble>>;
/** A stand-in with the address of the real one, and Pebble behind it. */
function acme(
  service: CertificateServiceKind,
  real: Pebble,
  host: string | undefined,
  more: Partial<Stand> & { path?: string },
) {
  const root = more.path;
  const orders = new Set<string>();
  const revoked: string[] = [];
  const own = new URL(real.directory);
  const route = async (request: Request) => {
    const url = new URL(request.url);
    const path = url.pathname === root ? own.pathname : url.pathname;
    const text = await request.text();
    const answer = await fetch(`${own.origin}${path}${url.search}`, {
      method: request.method,
      headers: { ...Object.fromEntries(request.headers), host: url.host },
      ...(text && { body: text }),
      tls: { ca: real.ca },
    } as RequestInit);
    if (path === "/finalize-order" || path.startsWith("/finalize-order/")) if (answer.ok) orders.add(path);
    if (path === "/revoke-cert" && answer.ok) {
      const { payload } = JSON.parse(text) as { payload: string };
      const { certificate } = JSON.parse(Buffer.from(payload, "base64url").toString());
      revoked.push(readCertificate(new Uint8Array(Buffer.from(certificate, "base64url"))).serial);
    }
    return answer;
  };
  return {
    ...{ service, settings: {} },
    ...{ connection: [service, { terms: true }], ...more },
    routes: { [host ?? own.host]: route, ...more.routes },
    // The last step is the one that signs.
    isWrite: (request: Request) => /finalize-order|revoke-cert/.test(request.url),
    placed: () => orders.size,
    revoked: () => revoked,
    root: () => pems(real.ca).at(-1)!,
  } as AuthorityStand;
}
let open: Pebble;
let closed: Pebble;
beforeAll(async () => {
  open = await pebble(scratch("hirz-pebble"), "127.0.0.1", dns.address);
  closed = await pebble(scratch("hirz-pebble"), "127.0.0.1", dns.address, { "kid-1": key });
  ends.push(open.stop, closed.stop);
}, 60_000);

test("lets-encrypt: issue, renew and revoke, and a lost answer never orders twice", async () => {
  await story(
    acme("lets-encrypt", open, "acme-staging-v02.api.letsencrypt.org", {
      path: "/directory",
      settings: { profile: "shortlived" },
      connection: ["lets-encrypt", { terms: true, staging: true }],
    }),
  );
}, 60_000);

test("acme: any authority with a directory, with an authority of its own and a key to get in", async () => {
  const directory = closed.directory;
  const settings = { directory, ca: closed.ca, keyId: "kid-1", macKey: key, email: "ops@example.com", terms: true };
  const { connection } = await story(acme("acme", closed, undefined, { connection: ["acme", settings] }));
  const shown = await bench.boss.call(connections.list, {});
  const row = shown.items.find(({ id }) => id === connection.id)!;
  // The account is known, and its key and the secret are not shown.
  expect(row.account).toStartWith("https://127.0.0.1");
  expect(JSON.stringify(row)).not.toContain(key);
  expect(JSON.stringify(row)).not.toContain("PRIVATE");
  // Another directory is another place, so the secret for it has to be typed.
  const other = { settings: { directory: open.directory, ca: open.ca, keyId: "kid-1", terms: true } };
  expect(await refused(bench.boss.call(connections.update, { connection: row.id, body: other }))).toBe(
    "invalid_request",
  );
  const wrong = { kind: "acme" as const, name: "Wrong", settings: { ...settings, macKey: key.replace("z", "y") } };
  expect(await refused(bench.boss.call(connections.create, { body: wrong }))).toBe("provider_failed");
}, 60_000);

test("zerossl: the key of the account opens the door, and then it is the same", async () => {
  const asked: string[] = [];
  await story(
    acme("zerossl", closed, "acme.zerossl.com", {
      path: "/v2/DV90",
      connection: ["zerossl", { apiKey: "zero-key", terms: true }],
      routes: {
        "api.zerossl.com": (request) => {
          const { pathname, searchParams } = new URL(request.url);
          asked.push(`${request.method} ${pathname}`);
          const good = searchParams.get("access_key") === "zero-key";
          return Response.json(good ? { success: true, eab_kid: "kid-1", eab_hmac_key: key } : { success: false });
        },
      },
    }),
  );
  expect(new Set(asked)).toEqual(new Set(["POST /acme/eab-credentials"]));
}, 60_000);

test("godaddy: the address and the key come from the account, and it takes only RSA", async () => {
  const stand = acme("godaddy", closed, "acme.godaddy.example", {
    path: "/dir",
    connection: ["godaddy", { key: "gd", keySecret: "gd-secret", customer: "4711", terms: true }],
    routes: {
      "api.godaddy.com": (request) => {
        if (request.headers.get("authorization") !== "sso-key gd:gd-secret") return new Response("{}", { status: 401 });
        const { pathname } = new URL(request.url);
        if (pathname === "/v1/shoppers/4711") return Response.json({ customerId: "c-1" });
        return pathname === "/v2/customers/c-1/certificates/acme/externalAccountBinding"
          ? Response.json({ directoryUrl: "https://acme.godaddy.example/dir", keyId: "kid-1", hmacKey: key })
          : new Response("{}", { status: 404 });
      },
    },
  });
  const { profile } = await story(stand);
  expect(profile.keyKinds).toEqual(["rsa-2048", "rsa-3072", "rsa-4096"]);
  const curve = { keyKinds: ["ecdsa-p256" as const] };
  expect(
    await refused(bench.boss.call(certificateProfiles.update, { ...at, profile: profile.name, body: curve })),
  ).toBe("invalid_request");
}, 60_000);

// ---- What is the same for all of them ----

test("each DNS service gets the records, keeps what others wrote there, and loses only ours", async () => {
  const { boss, road } = bench;
  for (const [kind, make] of Object.entries(zoneStands)) {
    const zones = make(dns);
    road.use(acme("lets-encrypt", open, "acme-v02.api.letsencrypt.org", { path: "/directory" }));
    Object.assign(road.routes, zones.routes);
    const ca = await bench.connect({ connection: ["lets-encrypt", { terms: true }] });
    const writes = await bench.connect(zones);
    const name = `dns ${kind}`;
    await boss.call(authorities.connect, {
      ...at,
      body: { name, service: "lets-encrypt", connection: ca.id, dns: writes.id, profile: `dns-${kind}` },
    });
    const host = `${kind}.example.com`;
    // Both of them want a value of their own under the same name.
    const wish = { profile: `dns-${kind}`, names: [host, `*.${host}`] };
    if (["aws", "google-cloud", "azure"].includes(kind)) dns.set(`_acme-challenge.${host}`, "TXT", ["somebody-else"]);
    const { certificate } = await boss.call(certificates.create, { ...at, body: wish });
    expect(await work(certificate!.id), kind).toMatchObject({ version: 1, problem: null });
    expect(dns.get(`_acme-challenge.${host}`, "TXT")).toEqual(
      ["aws", "google-cloud", "azure"].includes(kind) ? ["somebody-else"] : [],
    );
    dns.set(`_acme-challenge.${host}`, "TXT", []);
    // Somebody who may not write into the zone itself sends this one name on.
    dns.set(`_acme-challenge.shop.elsewhere.test`, "CNAME", [`proof.${host}`]);
    const sent = await boss.call(certificates.create, { ...at, body: { ...wish, names: ["shop.elsewhere.test"] } });
    expect(await work(sent.certificate!.id), kind).toMatchObject({ version: 1 });
    expect(await refused(boss.call(connections.delete, { connection: writes.id }))).toBe("in_use");
  }
}, 120_000);

test("without a connection for DNS a person writes the records, and it goes on by itself", async () => {
  const { boss } = bench;
  const { profile } = await connected(
    acme("lets-encrypt", open, "acme-v02.api.letsencrypt.org", { path: "/directory" }),
    true,
  );
  const { certificate } = await boss.call(certificates.create, {
    ...at,
    body: { profile: profile.name, names: ["hand.example.com"] },
  });
  const { id } = certificate!;
  const waits = await work(id);
  expect(waits).toMatchObject({ state: "ordering", problem: null });
  const [record] = waits.versions[0]!.records;
  expect(record).toMatchObject({ name: "_acme-challenge.hand.example.com", type: "TXT" });
  // Looking again asks for nothing new.
  expect((await work(id)).versions[0]!.records).toEqual([record!]);
  dns.set(record!.name, "TXT", [record!.value]);
  expect(await work(id)).toMatchObject({ version: 1, versions: [{ records: [] }] });
  dns.set(record!.name, "TXT", []);

  // Nobody wants the next one any more. Nothing is signed for it, although its record is there.
  const other = (
    await boss.call(certificates.create, { ...at, body: { profile: profile.name, names: ["gone.example.com"] } })
  ).certificate!;
  const [open_] = (await work(other.id)).versions[0]!.records;
  dns.set(open_!.name, "TXT", [open_!.value]);
  expect(await boss.call(certificates.revoke, { ...at, certificate: other.id, body: {} })).toMatchObject({
    state: "revoked",
  });
  expect(await work(other.id)).toMatchObject({ version: 0, state: "revoked", versions: [{ certificate: null }] });
  await boss.call(certificates.delete, { ...at, certificate: other.id });
}, 60_000);

test("a request with a key from elsewhere, and what an authority cannot do is told before anybody is asked", async () => {
  const { boss, road } = bench;
  const stand = await authorityStands["aws-pca"]();
  const { profile, authority } = await connected(stand);
  const { key } = await newPair("ecdsa-p256");
  const request = writeRequest(key, { commonName: "own.example.com" }, { names: ["own.example.com"] });
  const { certificate } = await boss.call(certificates.create, { ...at, body: { profile: profile.name, request } });
  const got = await work(certificate!.id);
  expect(got).toMatchObject({ version: 1, hasKey: false, nextTryAt: null });
  expect(belongs(key, got.versions[0]!.certificate!)).toBe(true);
  expect(new X509Certificate(got.versions[0]!.certificate!).subject).toBe("CN=own.example.com");

  // Its token counts for five minutes only. After that nobody can tell, and a person decides.
  road.trouble = "lost";
  await boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: { request } });
  await work(certificate!.id);
  await system()
    .update(certificateVersions)
    .set({ askedAt: new Date(Date.now() - 600_000) })
    .where(sql`certificate_id = ${certificate!.id} and version = 2`);
  const unsure = await work(certificate!.id);
  expect(unsure.versions[0]).toMatchObject({ state: "failed", problem: expect.stringContaining("does not tell") });
  expect(stand.placed()).toBe(2);
  // The old one is as good as before.
  expect(unsure.version).toBe(1);
  await boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: {} });
  expect(await work(certificate!.id)).toMatchObject({ version: 3, problem: null });

  // An authority that is still needed does not go away.
  expect(await refused(boss.call(authorities.delete, { ...at, authority: authority.id }))).toBe("in_use");
  expect(await refused(boss.call(authorities.renew, { ...at, authority: authority.id, body: {} }))).toBe("conflict");
  const below = { name: "Below", kind: "intermediate" as const, parent: authority.id };
  expect(await refused(boss.call(authorities.create, { ...at, body: below }))).toBe("conflict");

  const le = await connected(acme("lets-encrypt", open, "acme-v02.api.letsencrypt.org", { path: "/directory" }));
  const wish = (body: object) =>
    refused(boss.call(certificates.create, { ...at, body: { profile: le.profile.name, ...body } }));
  expect(await wish({ names: ["10.0.0.1"] })).toBe("invalid_request");
  expect(await wish({ names: ["a.example.com"], commonName: "Shop Inc" })).toBe("invalid_request");
  const long = { maxDays: 825 };
  expect(await refused(boss.call(certificateProfiles.update, { ...at, profile: le.profile.name, body: long }))).toBe(
    "invalid_request",
  );
  const acm = await connected(await authorityStands["aws-acm"](dns));
  const keep = { profile: acm.profile.name, request };
  expect(await refused(boss.call(certificates.create, { ...at, body: keep }))).toBe("invalid_request");
  // A connection of another kind, or DNS where nobody looks into it.
  const mixed = { name: "Mixed", service: "digicert" as const, connection: acm.connection.id, settings: {} };
  expect(await refused(boss.call(authorities.connect, { ...at, body: mixed }))).toBe("invalid_request");
}, 60_000);

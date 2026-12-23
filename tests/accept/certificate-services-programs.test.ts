import { afterAll, beforeAll, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Body, contract } from "@hirz/contracts";
import { work } from "../../apps/api/src/jobs";
import { start } from "../../apps/api/src/services";
import { acmeClient } from "../support/acme";
import { at, certificateServer, openssl, pems } from "../support/certificates";
import { commandLine, until } from "../support/cli";
import { type DnsServer, dnsServer } from "../support/dns";
import { runGuide } from "../support/guide";
import { pebble } from "../support/pebble";
import { scratch } from "../support/scratch";
import { join as joins, refused } from "../support/server";

const { authorities, certificateClients, certificateProfiles, certificates, connections, projects, requests } =
  contract;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let worker: Awaited<ReturnType<typeof start>>;
let dns: DnsServer;
let others: Awaited<ReturnType<typeof pebble>>;
let env: Record<string, string>;
let root: string;
/** Somebody who writes every record into DNS that a certificate asks for. */
let writes = true;
const seen = new Set<string>();
let stopping = false;
let writer: Promise<void> | undefined;
const all = async () => (await boss.call(certificates.list, { ...at, query: {} })).items;
beforeAll(async () => {
  [{ server, boss }, dns] = await Promise.all([certificateServer(), dnsServer()]);
  others = await pebble(scratch("hirz-others"), "127.0.0.1", dns.address);
  root = pems(others.ca).at(-1)!;
  Object.assign(server.config, { HIRZ_NAME_SERVERS: [dns.address], HIRZ_ALLOW_PRIVATE_TARGETS: true });
  worker = await start(server.config, { worker: true, mail: async () => {} });
  await work(worker);
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  env = { HIRZ_URL: server.url, HIRZ_TOKEN: token, HIRZ_PROJECT: "shop" };
  const settings = { directory: others.directory, ca: others.ca, terms: true };
  const { id } = await boss.call(connections.create, { body: { kind: "acme", name: "Others", settings } } as never);
  const { profile } = await boss.call(authorities.connect, {
    ...at,
    body: { name: "Others", service: "acme", connection: id, settings: {}, profile: "lets-encrypt" },
  });
  await boss.call(certificateProfiles.create, {
    ...at,
    body: {
      ...{ name: "careful", authority: profile!.authority.id, keyKinds: profile!.keyKinds, usages: ["server"] },
      ...{ maxDays: 90, steps: [{ approvers: [], needed: 1 }] },
    },
  });
  const write = async () => {
    if (!writes) return;
    for (const { id, state, version } of await all().catch(() => [])) {
      if (state !== "ordering" && version > 1) continue;
      const { versions } = await boss.call(certificates.get, { ...at, certificate: id });
      const records = versions[0]!.records.filter(({ value }) => !seen.has(value));
      for (const { name, type, value } of records) {
        dns.set(name, type, [value]);
        seen.add(value);
      }
      // As with the button in the dashboard.
      if (records.length) await boss.call(certificates.renew, { ...at, certificate: id, body: {} });
    }
  };
  writer = (async () => {
    for (; !stopping; await Bun.sleep(400)) await write();
  })();
}, 90_000);
afterAll(async () => {
  stopping = true;
  await writer;
  await worker?.stop();
  await others?.stop();
  dns?.stop();
  await server?.stop();
}, 60_000);
const program = (name: string, kind: Body<typeof certificateClients.create>["kind"], profile = "lets-encrypt") =>
  boss.call(certificateClients.create, { ...at, body: { name, kind, profile } });
const named = async (name: string) => (await all()).filter((one) => one.name === name);

test("docs/certificate-services.md: one command orders, says what to write into DNS, waits, and renews", async () => {
  const folder = scratch("hirz-others-guide");
  const steps = await runGuide("docs/certificate-services.md", { folder, env, part: "" });
  const read = (name: string) => readFileSync(join(folder, "tls", name), "utf8");
  const pem = read("www.example.com.crt");
  expect(await openssl({ certificate: pem, chain: pem + root })).toBe("OK");
  expect(new X509Certificate(pem).subjectAltName).toBe("DNS:www.example.com, DNS:example.com");
  // Everybody has the root of a public authority already.
  expect(existsSync(join(folder, "tls/root.crt"))).toBe(false);
  expect(steps.map(({ said }) => said).join("\n")).toContain("www.example.com is renewed. This is version 2.");
}, 90_000);

test("whoever does not wait comes back to the same order, and so does the agent", async () => {
  writes = false;
  const cli = commandLine(server.url, env);
  const get = (...more: string[]) => cli.run(["cert", "get", "slow.example.com", "--rule", "lets-encrypt", ...more]);
  const first = await get("--wait", "3");
  expect(first.code).toBe(7);
  expect(first.problems).toContain("Others is signing it.");
  await until(async () => (await get("--wait", "0")).problems.includes("_acme-challenge.slow.example.com  TXT  "));
  writeFileSync(
    join(cli.folder, "agent.yaml"),
    JSON.stringify({
      files: [{ certificate: "slow.example.com", rule: "lets-encrypt", project: "shop", to: "slow.pem" }],
    }),
  );
  const agent = await cli.run(["agent", "agent.yaml", "--once"]);
  expect([agent.code, agent.problems]).toEqual([
    7,
    expect.stringContaining("Others is still signing the certificate for slow.example.com."),
  ]);
  writes = true;
  expect(await get()).toMatchObject({ code: 0 });
  expect(await cli.run(["agent", "agent.yaml", "--once"])).toMatchObject({ code: 0 });
  expect(readFileSync(join(cli.folder, "slow.pem"), "utf8")).toStartWith(
    readFileSync(join(cli.folder, "slow.example.com.crt"), "utf8"),
  );
  expect(await named("slow.example.com")).toHaveLength(1);
}, 90_000);

test("an authority that refuses is not asked over and over by an agent, only when a person says so", async () => {
  const cli = commandLine(server.url, env);
  const name = "shop.blocked-domain.example";
  const asked = await cli.run(["cert", "get", name, "--rule", "lets-encrypt"]);
  expect([asked.code, asked.problems]).toEqual([
    1,
    expect.stringContaining(`Others did not sign the certificate for ${name}.`),
  ]);
  writeFileSync(
    join(cli.folder, "agent.yaml"),
    JSON.stringify({ files: [{ certificate: name, rule: "lets-encrypt", project: "shop", to: "shop.pem" }] }),
  );
  for (let i = 0; i < 2; i++) {
    const { code, problems } = await cli.run(["agent", "agent.yaml", "--once"]);
    expect([code, problems]).toEqual([1, expect.stringContaining(`hirz cert renew ${name}`)]);
  }
  const versions = async () => {
    const [one, ...more] = await named(name);
    expect(more).toEqual([]);
    return (await boss.call(certificates.get, { ...at, certificate: one!.id })).versions.map(({ state }) => state);
  };
  expect(await versions()).toEqual(["failed"]);
  expect((await cli.run(["cert", "renew", name])).problems).toContain("did not sign");
  expect(await versions()).toEqual(["failed", "failed"]);
}, 60_000);

test("a yes is what places the order", async () => {
  const body = { profile: "careful", names: ["asked.example.com"] };
  const { certificate, request } = await boss.call(certificates.create, { ...at, body });
  expect(certificate).toBeNull();
  expect(await named("asked.example.com")).toEqual([]);
  // Nobody says yes to what they asked for themselves.
  const mira = await joins(server, boss, "Mira");
  const rules = [{ effect: "allow" as const, actions: ["project.read" as const, "certificates.manage" as const] }];
  await boss.call(projects.grant, { ...at, body: { principal: { kind: "user", id: mira.person.id }, rules } });
  await mira.call(requests.review, { ...at, request: request!, body: { decision: "approve" } });
  await until(async () => (await named("asked.example.com"))[0]?.state === "good", 30);
}, 60_000);

test("ACME: a program orders here, and its order says that it is processed until the authority there has signed", async () => {
  const made = await program("proxy", "acme");
  const client = await acmeClient(made.address, made);
  expect((await client.register({ termsOfServiceAgreed: true })).status).toBe(201);
  writes = false;
  const placed = await client.order("proxy.example.com");
  const { csr } = await client.request(["proxy.example.com"]);
  const sent = await client.post(placed.body.finalize, { csr });
  expect(sent.body).toMatchObject({ status: "processing" });
  const order = placed.headers.get("location")!;
  expect((await client.post(order)).body.status).toBe("processing");
  writes = true;
  const done = await until(async () => {
    const { body } = await client.post(order);
    return body.status === "valid" && body;
  }, 30);
  const pem = (await client.post(done.certificate)).body as string;
  expect(await openssl({ certificate: pem, chain: pem + root })).toBe("OK");
  expect(await named("proxy.example.com")).toMatchObject([{ via: "acme", version: 1, hasKey: false }]);

  const { csr: blocked } = await client.request(["proxy.blocked-domain.example"]);
  const no = await client.order("proxy.blocked-domain.example");
  await client.post(no.body.finalize, { csr: blocked });
  const end = await until(async () => {
    const { body } = await client.post(no.headers.get("location")!);
    return body.status === "invalid" && body;
  }, 30);
  expect(end.error).toMatchObject({ type: expect.stringContaining("urn:ietf:params:acme:error:") });
}, 60_000);

test("EST: a device is told to come again, and gets the certificate then. SCEP needs a key that is here", async () => {
  const { address, user, secret } = await program("router", "est");
  const { csr } = await (await acmeClient((await program("only for the request", "acme")).address)).request([
    "router.example.com",
  ]);
  const enrol = () =>
    fetch(`${address}/simpleenroll`, {
      method: "POST",
      body: Buffer.from(csr, "base64url").toString("base64"),
      headers: { "content-type": "application/pkcs10", authorization: `Basic ${btoa(`${user}:${secret}`)}` },
    });
  const first = await enrol();
  expect([first.status, first.headers.get("retry-after")]).toEqual([202, "60"]);
  const then = await until(async () => {
    const answer = await enrol();
    return answer.status === 200 ? answer : undefined;
  }, 30);
  expect(then.headers.get("content-type")).toStartWith("application/pkcs7-mime");
  expect(await named("router.example.com")).toMatchObject([{ via: "est", version: 1 }]);
  // Now it is known who stands above it.
  expect((await fetch(`${address}/cacerts`)).status).toBe(200);
  expect((await refused(program("phone", "scep"))).code).toBe("conflict");
}, 60_000);

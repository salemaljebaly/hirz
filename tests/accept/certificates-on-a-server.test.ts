import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "node:tls";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { at, certificateServer, ocsp, openssl, started } from "../support/certificates";
import { commandLine, until } from "../support/cli";
import { runGuide } from "../support/guide";
import { scratch } from "../support/scratch";
import { join as joins } from "../support/server";

const { certificates, certificateProfiles, requests } = contract;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let env: Record<string, string>;
let root: string;
const box = `hirz-nginx-${crypto.randomUUID().slice(0, 8)}`;
const port = 20_000 + Math.floor(Math.random() * 20_000);
beforeAll(async () => {
  ({ server, boss } = await certificateServer());
  await started(boss, ["shop.internal"]);
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  env = { HIRZ_URL: server.url, HIRZ_TOKEN: token, HIRZ_PROJECT: "shop" };
  const [authority] = (await boss.call(contract.authorities.list, at)).items.filter(({ kind }) => kind === "root");
  const { versions } = await boss.call(contract.authorities.get, { ...at, authority: authority!.id });
  root = versions[0]!.certificate!;
}, 60_000);
afterAll(async () => {
  await $`docker rm -fv ${box}`.quiet().nothrow();
  await server.stop();
}, 60_000);

/** What a client that trusts nothing but the root sees at the door of the server. */
const seen = (servername: string) =>
  new Promise<string>((done, fail) => {
    const socket = connect({ host: "127.0.0.1", port, servername, ca: root }, () => {
      done(socket.getPeerX509Certificate()!.serialNumber);
      socket.destroy();
    });
    socket.on("error", fail);
  });
const named = async (...names: string[]) =>
  (await boss.call(certificates.list, { ...at, query: {} })).items.filter(
    (one) => one.names.join() === names.join() && one.state === "good",
  );

test("docs/certificates.md: a web server gets its certificate, its renewal, and a new one after a revocation", async () => {
  const folder = scratch("hirz-tls");
  const tls = join(folder, "etc");
  mkdirSync(tls);
  writeFileSync(
    join(folder, "site.conf"),
    `server { listen ${port} ssl; ssl_certificate ${tls}/api.crt; ssl_certificate_key ${tls}/api.key; return 200 ok; }`,
  );
  const steps = await runGuide("docs/certificates.md", {
    folder,
    env,
    replace: { "/etc/nginx/tls": tls },
    forever: ["agent"],
    programs: {
      // The first time it starts, as the service of a real machine does. After that it reads its files again.
      nginx: `docker exec ${box} nginx "$@" 2>/dev/null || docker run -d --name ${box} --network host -v ${folder}:${folder}:ro -v ${folder}/site.conf:/etc/nginx/conf.d/default.conf:ro nginx:alpine`,
    },
    look: async (logs) => {
      await until(() => logs("agent").split(`${tls}/api.crt is new.`).length === 3);
      const [now] = await named("api.shop.internal");
      const { versions } = await boss.call(certificates.get, { ...at, certificate: now!.id });
      // The page takes the first one back at its end. The server has another already.
      const serial = versions.at(-1)!.serial!.replaceAll(":", "").toUpperCase();
      await until(async () => (await seen("api.shop.internal")) === serial);
      expect(statSync(join(tls, "api.key")).mode & 0o777).toBe(0o600);

      // A renewal arrives without anybody touching the machine.
      const next = await boss.call(certificates.renew, { ...at, certificate: now!.id, body: {} });
      const other = next.certificate!.versions.find(({ version }) => version === 2)!.serial!;
      await until(async () => (await seen("api.shop.internal")) === other.replaceAll(":", "").toUpperCase());
    },
  });
  const said = (part: string) => steps.find(({ step }) => step.includes(part))!.said;
  expect(said("cert list")).toMatch(/www\.shop\.internal +good +\d{4}-\d\d-\d\d +by itself +Shop authority/);
  expect(said("cert list")).toContain("www.shop.internal is renewed. This is version 2.");
  expect(said("cert revoke")).toContain("api.shop.internal is revoked.");
  const read = (name: string) => readFileSync(join(folder, "tls", name), "utf8");
  expect(read("root.crt")).toBe(root);
  expect(
    await openssl({ certificate: read("www.shop.internal.crt"), chain: read("www.shop.internal.crt") + root }),
  ).toBe("OK");
  const [till] = await named("till.shop.internal");
  expect(till).toMatchObject({ hasKey: false, nextTryAt: null });
  const all = (await boss.call(certificates.list, { ...at, query: { state: "revoked" } })).items;
  expect(all.map(({ name }) => name)).toEqual(["api.shop.internal"]);
  const { versions } = await boss.call(certificates.get, { ...at, certificate: all[0]!.id });
  expect(versions[0]!.reason).toBe("keyCompromise");
  expect(await ocsp(versions[0]!)).toContain("revoked");
}, 120_000);

test("an agent that needs a yes asks once, waits, and goes on by itself", async () => {
  const { items } = await boss.call(contract.authorities.list, at);
  const authority = items.find(({ kind }) => kind === "intermediate")!.id;
  await boss.call(certificateProfiles.create, {
    ...at,
    body: { name: "careful", authority, steps: [{ approvers: [], needed: 1 }] },
  });
  const cli = commandLine(server.url, env);
  const both = join(cli.folder, "db.pem");
  writeFileSync(
    join(cli.folder, "agent.yaml"),
    JSON.stringify({
      every: 5,
      files: [
        { certificate: ["db.shop.internal", "db2.shop.internal"], rule: "careful", project: "shop", to: "db.pem" },
      ],
    }),
  );
  const once = await cli.run(["agent", "agent.yaml", "--once"]);
  expect(once.code).toBe(6);
  expect(once.problems).toContain("The certificate for db.shop.internal waits until somebody says yes.");
  const child = cli.start(["agent", "agent.yaml"]);
  try {
    await Bun.sleep(6000);
    const open = (await boss.call(requests.list, { query: { state: "open" } })).items;
    expect(open.length).toBe(1);
    expect(existsSync(both)).toBe(false);
    // Nobody says yes to what they asked for themselves.
    const mira = await joins(server, boss, "Mira");
    await boss.call(contract.projects.grant, {
      ...at,
      body: {
        principal: { kind: "user", id: mira.person.id },
        rules: [{ effect: "allow", actions: ["project.read", "certificates.manage"] }],
      },
    });
    await mira.call(requests.review, { ...at, request: open[0]!.id, body: { decision: "approve" } });
    await until(() => existsSync(both));

    // The key is fetched once. Somebody who breaks the file gets it back.
    const fetched = async () => {
      const { items } = await boss.call(contract.audit.list, { query: { action: "certificates.files", limit: 200 } });
      return items.length;
    };
    const [before, whole] = [await fetched(), readFileSync(both, "utf8")];
    await Bun.sleep(6000);
    expect(await fetched()).toBe(before);
    writeFileSync(both, whole.slice(0, 900));
    await until(() => readFileSync(both, "utf8") === whole);
    expect(await fetched()).toBe(before + 1);
  } finally {
    child.kill("SIGTERM");
    await child.exited;
  }
  // One file with everything, as HAProxy wants it.
  const text = readFileSync(both, "utf8");
  const parts = [...text.matchAll(/BEGIN ([A-Z ]+)-/g)].map(([, what]) => what!);
  expect(parts).toEqual(["CERTIFICATE", "CERTIFICATE", "PRIVATE KEY"]);
  expect(await openssl({ certificate: text, chain: text + root })).toBe("OK");
}, 60_000);

test("mistakes are told before anything is written", async () => {
  const cli = commandLine(server.url, env);
  const config = async (file: object) => {
    writeFileSync(join(cli.folder, "agent.yaml"), JSON.stringify({ files: [{ project: "shop", ...file }] }));
    return (await cli.run(["agent", "agent.yaml", "--once"])).problems;
  };
  expect(await config({ certificate: "a.shop.internal", to: "a.crt", format: "env" })).toContain("files.0");
  expect(await config({ certificate: "a.shop.internal", to: "a.crt", key: "a.crt" })).toContain("written by two");
  expect(await config({ certificate: "a.other.test", rule: "default", to: "a.crt" })).toContain(
    "may not sign for a.other.test",
  );
  const why = await cli.run(["cert", "revoke", "a.shop.internal"]);
  expect([why.code, why.problems]).toEqual([
    5,
    expect.stringContaining("There is no certificate for a.shop.internal."),
  ]);
  expect((await cli.run(["cert", "sell"])).problems).toContain("cert list".slice(5));
}, 60_000);

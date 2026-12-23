import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { connect, createServer as tlsServer } from "node:tls";
import { type Body, contract } from "@hirz/contracts";
import { $ } from "bun";
import { acmeSamples } from "../../apps/web/lib/client-samples";
import { accountKey, acmeClient } from "../support/acme";
import { at, certificateServer, ocsp, openssl, started } from "../support/certificates";
import { until } from "../support/cli";
import { runGuide } from "../support/guide";
import { nameServer } from "../support/names";
import { scratch } from "../support/scratch";

const { certificateClients, certificateProfiles, certificates, requests } = contract;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let names: Awaited<ReturnType<typeof nameServer>>;
let root: string;
beforeAll(async () => {
  names = await nameServer({
    ...{ certbot: "127.0.0.2", caddy: "127.0.0.3", web: "127.0.0.4", "far.web": "127.0.0.4", tls: "127.0.0.5" },
    ...{ nobody: "127.0.0.9" },
  });
  ({ server, boss } = await certificateServer());
  server.config.HIRZ_NAME_SERVERS = [names.address];
  server.config.HIRZ_ALLOW_PRIVATE_TARGETS = true;
  const made = await started(boss, ["shop.internal", "127.0.0.0/8"]);
  const { versions } = await boss.call(contract.authorities.get, { ...at, authority: made.root.id });
  root = versions[0]!.certificate!;
}, 90_000);
afterAll(async () => {
  await names.stop();
  await server.stop();
}, 60_000);

const program = (name: string, more: Partial<Body<typeof certificateClients.create>> = {}) =>
  boss.call(certificateClients.create, { ...at, body: { name, kind: "acme", profile: "default", ...more } });
const named = async (name: string) => {
  const { items } = await boss.call(certificates.list, { ...at, query: { search: name } });
  return items.filter((one) => one.name === name);
};
const verified = (pem: string) => openssl({ certificate: pem, chain: pem + root });
const serialOf = (pem: string) => new X509Certificate(pem).serialNumber;
const takeBack = async (name: string) => {
  const [one] = await named(name);
  await boss.call(certificates.revoke, { ...at, certificate: one!.id, body: { reason: "keyCompromise" } });
};

describe("programs that everybody uses", () => {
  test("docs/certificate-programs.md: what the page says about Caddy and certbot is enough", async () => {
    const page = "docs/certificate-programs.md";
    const made = await program("as in the docs");
    const folder = scratch("hirz-programs-guide");
    const box = `hirz-caddy-${crypto.randomUUID().slice(0, 8)}`;
    const sudo = 'exec "$@"';
    const address = { "https://hirz.example.com/acme/…/directory": made.address };
    const inside = `docker run -d --name ${box} --network host -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine`;
    try {
      await runGuide(page, {
        part: "Caddy",
        folder,
        programs: { sudo, caddy: inside },
        replace: { "eab KEY_ID KEY": `eab ${made.user} ${made.secret}`, ...address },
      });
      await until(async () => (await named("shop.internal")).length, 30);
    } finally {
      await $`docker rm -fv ${box}`.quiet().nothrow();
    }
    const places = 'for one in config work logs; do set -- "$@" "--$one-dir" "$PWD/$one"; done';
    await runGuide(page, {
      part: "certbot",
      folder,
      programs: { sudo, certbot: `${places}\nexec uvx certbot@5.12.1 "$@" -n` },
      env: process.env as Record<string, string>,
      replace: { ...address, KEY_ID: made.user, "--eab-hmac-key KEY": `--eab-hmac-key ${made.secret}` },
    });
    expect(await verified(readFileSync(join(folder, "config/live/shop.internal/fullchain.pem"), "utf8"))).toBe("OK");
    // Two accounts, so two programs that know nothing of each other.
    expect((await named("shop.internal")).map(({ state }) => state)).toEqual(["good", "good"]);
    const text = readFileSync(join(import.meta.dir, "../..", page), "utf8");
    const facts = { address: "https://hirz.example.com/acme/…/directory", user: "KEY_ID", secret: "KEY" };
    for (const sample of [acmeSamples.caddy, acmeSamples.certbot])
      expect(text).toContain(sample({ ...facts, name: "shop.internal" }));
  }, 90_000);

  test("certbot proves over HTTP, renews, comes again when its certificate was taken back, and takes one back itself", async () => {
    const { address, user, secret } = await program("certbot", { prove: true });
    const folder = scratch("hirz-certbot");
    const certbot = async (...given: string[]) => {
      const args = given[0] === "renew" ? [...given, "--no-random-sleep-on-renew"] : given;
      const places = ["--config-dir", `${folder}/etc`, "--work-dir", `${folder}/work`, "--logs-dir", `${folder}/log`];
      const run = await $`uvx certbot@5.12.1 ${args} -n ${places} --server ${address}`.quiet().nothrow();
      return { code: run.exitCode, said: run.stdout.toString() + run.stderr.toString() };
    };
    const door = ["--standalone", "--http-01-address", "127.0.0.2"];
    const key = ["--eab-kid", user, "--eab-hmac-key", secret, "--agree-tos", "-m", "ops@shop.internal"];
    const first = await certbot("certonly", ...door, ...key, "-d", "certbot.shop.internal");
    expect(first).toMatchObject({ code: 0 });
    const read = () => readFileSync(`${folder}/etc/live/certbot.shop.internal/fullchain.pem`, "utf8");
    const one = read();
    expect(await verified(one)).toBe("OK");
    expect((await named("certbot.shop.internal"))[0]).toMatchObject({ via: "acme", version: 1, hasKey: false });

    // Long before the end nothing happens.
    expect((await certbot("renew")).said).toContain("No renewals were attempted");
    expect((await certbot("renew", "--force-renewal")).code).toBe(0);
    const two = read();
    expect(serialOf(two)).not.toBe(serialOf(one));
    // It is still one certificate, now in its second version.
    expect(await named("certbot.shop.internal")).toMatchObject([{ version: 2 }]);

    // Somebody here takes it back. Certbot asks when to renew, and hears: now.
    await takeBack("certbot.shop.internal");
    const again = await certbot("renew");
    expect(again.said).toContain("all renewals succeeded");
    const three = read();
    expect(serialOf(three)).not.toBe(serialOf(two));
    expect(await verified(three)).toBe("OK");

    const gone = await certbot(
      "revoke",
      "--cert-name",
      "certbot.shop.internal",
      "--reason",
      "keycompromise",
      "--no-delete-after-revoke",
    );
    expect(gone.code).toBe(0);
    const states = (await named("certbot.shop.internal")).map(({ state }) => state);
    expect(states).toEqual(["revoked", "revoked"]);
    expect(await ocsp({ certificate: three, chain: three.slice(three.indexOf("-----BEGIN", 10)) + root })).toContain(
      "revoked",
    );
  }, 120_000);

  test("Caddy proves over TLS, and gets a new one after the old one was taken back", async () => {
    const { address, user, secret } = await program("caddy", { prove: true });
    const folder = scratch("hirz-caddy");
    writeFileSync(
      join(folder, "Caddyfile"),
      `{
  admin off
  renew_interval 2s
  default_bind 127.0.0.3
}
caddy.shop.internal {
  tls {
    issuer acme {
      dir ${address}
      eab ${user} ${secret}
      disable_http_challenge
    }
  }
  respond ok
}
`,
    );
    const box = `hirz-caddy-${crypto.randomUUID().slice(0, 8)}`;
    await $`docker run -d --name ${box} --network host -v ${folder}/Caddyfile:/etc/caddy/Caddyfile:ro caddy:2-alpine`.quiet();
    const seen = () =>
      new Promise<string | undefined>((done) => {
        const socket = connect({ host: "127.0.0.3", port: 443, servername: "caddy.shop.internal", ca: root }, () => {
          done(socket.getPeerX509Certificate()!.serialNumber);
          socket.destroy();
        });
        socket.on("error", () => done(undefined));
      });
    try {
      const first = await until(seen, 30);
      expect(await named("caddy.shop.internal")).toMatchObject([{ via: "acme", state: "good" }]);
      await takeBack("caddy.shop.internal");
      // It asks again after hours. We take away what it remembers, as if they had passed.
      const forget = `rm -rf /data/caddy/ocsp; sed -i 's/"_retryAfter": *"20[0-9][0-9]/"_retryAfter":"2001/' /data/caddy/certificates/*/*/*.json`;
      await $`docker exec ${box} sh -c ${forget}`.quiet();
      await $`docker restart -t 1 ${box}`.quiet();
      await until(async () => ![undefined, first].includes(await seen()), 40);
      expect((await named("caddy.shop.internal")).map(({ state }) => state).sort()).toEqual(["good", "revoked"]);
    } catch (error) {
      throw new Error(`${error}\n${(await $`docker logs --tail 30 ${box}`.quiet().nothrow()).stderr}`);
    } finally {
      await $`docker rm -fv ${box}`.quiet();
    }
  }, 90_000);
});

describe("what has to be proven", () => {
  let web: Server;
  const pages = new Map<string, string>();
  beforeAll(async () => {
    web = createServer((request, response) => {
      const text = pages.get(request.url!);
      if (text?.startsWith("to ")) return response.writeHead(302, { location: text.slice(3) }).end();
      return response.writeHead(text ? 200 : 404).end(text);
    });
    await new Promise<void>((done) => web.listen(80, "127.0.0.4", done));
  });
  afterAll(() => web.close());

  test("each way, a name with a star only over DNS, and an address without a name", async () => {
    await boss.call(certificateProfiles.update, { ...at, profile: "default", body: { wildcards: true } });
    const client = await acmeClient((await program("ways", { prove: true, open: true })).address);
    expect((await client.register()).status).toBe(201);
    const { body: order } = await client.order(
      "web.shop.internal",
      "*.web.shop.internal",
      "127.0.0.4",
      "tls.shop.internal",
    );
    expect(order.status).toBe("pending");
    const all = await Promise.all(order.authorizations.map((url: string) => client.post(url)));
    const kinds = all.map(({ body }) => [
      body.identifier.value,
      body.wildcard,
      body.challenges.map((c: any) => c.type),
    ]);
    expect(kinds).toEqual([
      ["web.shop.internal", undefined, ["http-01", "dns-01", "tls-alpn-01"]],
      ["web.shop.internal", true, ["dns-01"]],
      ["127.0.0.4", undefined, ["http-01", "tls-alpn-01"]],
      ["tls.shop.internal", undefined, ["http-01", "dns-01", "tls-alpn-01"]],
    ]);
    const { csr } = await client.request([
      "web.shop.internal",
      "*.web.shop.internal",
      "127.0.0.4",
      "tls.shop.internal",
    ]);
    expect((await client.post(order.finalize, { csr })).body.type).toEndWith(":orderNotReady");

    const challenge = (i: number, type: string) => all[i]!.body.challenges.find((c: any) => c.type === type);
    // Over HTTP, and through a page that sends us on.
    const [one, address] = [challenge(0, "http-01"), challenge(2, "http-01")];
    const well = "/.well-known/acme-challenge/";
    pages.set(well + one.token, `to http://far.web.shop.internal/there/${one.token}`);
    pages.set(`/there/${one.token}`, `${(await client.answerTo(one.token)).text}\n`);
    pages.set(well + address.token, (await client.answerTo(address.token)).text);
    expect((await client.post(one.url, {})).body).toMatchObject({ status: "valid", type: "http-01" });
    expect((await client.post(address.url, {})).body.status).toBe("valid");
    // Over DNS.
    const star = challenge(1, "dns-01");
    const record = (await client.answerTo(star.token)).hash.toString("base64url");
    const update = `server 127.0.0.1 ${names.port}\nupdate add _acme-challenge.web.shop.internal 1 TXT "${record}"\nsend\n`;
    await $`docker run --rm -i --network host --entrypoint nsupdate internetsystemsconsortium/bind9:9.20 < ${new Response(update)}`.quiet();
    expect((await client.post(star.url, {})).body.status).toBe("valid");
    // Over TLS, with a certificate that only says this.
    const tls = challenge(3, "tls-alpn-01");
    const folder = scratch("hirz-alpn");
    const hash = (await client.answerTo(tls.token)).hash.toString("hex");
    await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 -subj /CN=x -keyout ${folder}/key.pem -out ${folder}/cert.pem -addext subjectAltName=DNS:tls.shop.internal -addext ${`1.3.6.1.5.5.7.1.31=critical,DER:0420${hash}`}`.quiet();
    const door = tlsServer({
      key: readFileSync(`${folder}/key.pem`),
      cert: readFileSync(`${folder}/cert.pem`),
      ALPNProtocols: ["acme-tls/1"],
    });
    await new Promise<void>((done) => door.listen(443, "127.0.0.5", done));
    expect((await client.post(tls.url, {})).body).toMatchObject({ status: "valid" });
    door.close();

    expect((await client.post(client.at.newOrder, {})).status).toBe(400);
    const done = await client.post(order.finalize, { csr });
    expect(done.body.status).toBe("valid");
    const pem = (await client.post(done.body.certificate)).body;
    expect(await verified(pem)).toBe("OK");
    expect(new X509Certificate(pem).subjectAltName).toContain("IP Address:127.0.0.4");
  }, 60_000);

  test("nothing is issued for a name that was not proven", async () => {
    const client = await acmeClient((await program("liar", { open: true })).address);
    await client.register();
    const tries = [
      { name: "web.shop.internal", way: "http-01", says: "answered at port 80 with 404" },
      { name: "nobody.shop.internal", way: "http-01", says: "could not be reached at port 80" },
      { name: "missing.shop.internal", way: "http-01", says: "has no address" },
      { name: "nobody.shop.internal", way: "dns-01", says: "There is no TXT record at _acme-challenge.nobody" },
      { name: "web.shop.internal", way: "dns-01", says: "is another one" },
    ];
    const outcomes = await Promise.all(
      tries.map(async ({ name, way }) => {
        const { body: order } = await client.order(name);
        const { body: authorization } = await client.post(order.authorizations[0]);
        const challenge = authorization.challenges.find((c: any) => c.type === way);
        const { body } = await client.post(challenge.url, {});
        const { csr } = await client.request([name]);
        const ends = await client.post(order.finalize, { csr });
        const after = (await client.post(ends.body.type ? order.finalize.replace("finalize", "order") : "")).body;
        return { status: body.status, says: body.error?.detail, ends: ends.body.type, after: after.status };
      }),
    );
    expect(outcomes).toEqual(
      tries.map(({ says }) => ({
        ...{ status: "invalid", says: expect.stringContaining(says) },
        ...{ ends: "urn:ietf:params:acme:error:orderNotReady", after: "invalid" },
      })),
    );
    // A page that answers with the words of another client is no proof.
    const { body: order } = await client.order("web.shop.internal");
    const { body } = await client.post(order.authorizations[0]);
    const { token, url } = body.challenges[0];
    pages.set(`/.well-known/acme-challenge/${token}`, `${token}.${"A".repeat(43)}`);
    expect((await client.post(url, {})).body.status).toBe("invalid");
    expect(await named("nobody.shop.internal")).toEqual([]);
  }, 60_000);

  test("a server that may not look inside says so, and another way still works", async () => {
    server.config.HIRZ_ALLOW_PRIVATE_TARGETS = false;
    try {
      const client = await acmeClient((await program("outside", { open: true })).address);
      await client.register();
      const { body: order } = await client.order("web.shop.internal");
      const { body } = await client.post(order.authorizations[0]);
      const answer = await client.post(body.challenges[0].url, {});
      expect(answer.body.error.detail).toBe(
        "web.shop.internal is inside a private network. Reach it through a gateway, or whoever runs this server allows it with HIRZ_ALLOW_PRIVATE_TARGETS.",
      );
    } finally {
      server.config.HIRZ_ALLOW_PRIVATE_TARGETS = true;
    }
  }, 30_000);
});

describe("what is refused", () => {
  const typeOf = ({ body, status }: { body: any; status: number }) => [status, body.type?.split(":").at(-1)];
  test("messages that are old, changed, or from somebody else", async () => {
    const { address, user, secret } = await program("strict");
    const client = await acmeClient(address, { user, secret });
    const { at: to } = client;
    const register = (more: object) => client.post(to.newAccount, more);
    const plain = { termsOfServiceAgreed: true };
    expect(typeOf(await register(plain))).toEqual([403, "externalAccountRequired"]);
    const wrong = await client.binding({ user, secret: "A".repeat(43) });
    expect(typeOf(await register({ externalAccountBinding: wrong }))).toEqual([403, "unauthorized"]);
    const other = await client.binding({ user, secret }, (await accountKey()).jwk);
    expect(typeOf(await register({ externalAccountBinding: other }))).toEqual([403, "unauthorized"]);
    expect(typeOf(await register({ onlyReturnExisting: true }))).toEqual([400, "accountDoesNotExist"]);
    expect(typeOf(await client.register({ contact: ["tel:+218"] }))).toEqual([400, "invalidContact"]);
    expect((await client.register({ contact: ["mailto:ops@shop.internal"] })).status).toBe(201);
    // The same key again is the same account.
    const own = client.kid;
    const twice = await client.post(to.newAccount, {}, { keys: client.keys });
    expect([twice.status, twice.headers.get("location")]).toEqual([200, own]);

    const order = { identifiers: [{ type: "dns", value: "a.shop.internal" }] };
    const nonce = await client.nonce();
    expect((await client.post(to.newOrder, order, { nonce })).status).toBe(201);
    const replay = await client.post(to.newOrder, order, { nonce });
    expect(typeOf(replay)).toEqual([400, "badNonce"]);
    expect(replay.headers.get("replay-nonce")).toBeTruthy();
    expect(typeOf(await client.post(to.newOrder, order, { nonce: "bm9uY2U" }))).toEqual([400, "badNonce"]);
    // A nonce of one program is none for another.
    const { at: elsewhere } = await acmeClient((await program("elsewhere")).address);
    const foreign = (await fetch(elsewhere.newNonce, { method: "HEAD" })).headers.get("replay-nonce")!;
    expect(typeOf(await client.post(to.newOrder, order, { nonce: foreign }))).toEqual([400, "badNonce"]);
    expect(typeOf(await client.post(to.newOrder, order, { url: to.newAccount }))).toEqual([403, "unauthorized"]);
    expect(typeOf(await client.post(to.newOrder, order, { type: "application/json" }))).toEqual([415, "malformed"]);
    const signed = await client.sign(to.newOrder, order);
    const changed = { ...signed, payload: Buffer.from('{"identifiers":[]}').toString("base64url") };
    expect(typeOf(await client.send(to.newOrder, changed))).toEqual([400, "malformed"]);
    // The message names our account, but another key has signed it.
    const thief = { keys: await accountKey(), head: { kid: own, jwk: undefined } };
    expect(typeOf(await client.post(to.newOrder, order, thief))).toEqual([400, "malformed"]);
    expect(typeOf(await client.post(to.newOrder, order, { keys: await accountKey() }))).toEqual([400, "malformed"]);
  }, 60_000);

  test("names outside the rule, other names than ordered, and what belongs to another account", async () => {
    const { address, user, secret } = await program("rules");
    const [client, neighbour] = await Promise.all([1, 2].map(() => acmeClient(address, { user, secret })));
    await Promise.all([client!.register(), neighbour!.register()]);
    const out = await client!.order("a.shop.internal", "bank.com");
    expect([typeOf(out), out.body.detail]).toEqual([
      [400, "rejectedIdentifier"],
      expect.stringContaining("may not sign for bank.com"),
    ]);
    expect(typeOf(await client!.order("not a name"))).toEqual([400, "rejectedIdentifier"]);
    const { body: order } = await client!.order("mine.shop.internal");
    // Nothing has to be proven, because this program has a key and nothing else was wished.
    expect(order.status).toBe("ready");
    const wrongNames = [
      ["other.shop.internal"],
      ["mine.shop.internal", "more.shop.internal"],
      ["mine.shop.internal", "bank.com"],
    ];
    for (const names of wrongNames) {
      const { csr } = await client!.request(names);
      expect(typeOf(await client!.post(order.finalize, { csr }))).toEqual([400, "badCSR"]);
    }
    const { csr } = await client!.request(["mine.shop.internal"], "bank.com");
    expect(typeOf(await client!.post(order.finalize, { csr }))).toEqual([400, "badCSR"]);
    expect(typeOf(await client!.post(order.finalize, { csr: "AAAA" }))).toEqual([400, "badCSR"]);
    for (const url of [order.finalize, order.authorizations[0]])
      expect(typeOf(await neighbour!.post(url))).toEqual([404, "malformed"]);

    const { pem } = await client!.issue("mine.shop.internal");
    const der = Buffer.from(new X509Certificate(pem).raw).toString("base64url");
    const { revokeCert } = client!.at;
    expect(typeOf(await neighbour!.post(revokeCert, { certificate: der }))).toEqual([403, "unauthorized"]);
    expect(typeOf(await client!.post(revokeCert, { certificate: der, reason: 7 }))).toEqual([
      400,
      "badRevocationReason",
    ]);
    expect((await client!.post(revokeCert, { certificate: der, reason: 4 })).status).toBe(200);
    expect(typeOf(await client!.post(revokeCert, { certificate: der }))).toEqual([400, "alreadyRevoked"]);
  }, 60_000);

  test("a closed account, an old key after a new one, and a program that was cut off", async () => {
    const made = await program("ends");
    const client = await acmeClient(made.address, made);
    await client.register();
    const next = await accountKey("EdDSA");
    const { keyChange } = client.at;
    const inner = (keys: typeof next, url = keyChange) =>
      client.sign(
        keyChange,
        { account: client.kid, oldKey: client.keys.jwk },
        { keys, url, head: { nonce: undefined } },
      );
    expect(typeOf(await client.post(keyChange, await inner(next, client.at.newOrder)))).toEqual([400, "malformed"]);
    expect((await client.post(keyChange, await inner(next))).status).toBe(200);
    const head = { kid: client.kid, jwk: undefined };
    expect(typeOf(await client.order("a.shop.internal"))).toEqual([400, "malformed"]);
    const order = { identifiers: [{ type: "dns", value: "a.shop.internal" }] };
    expect((await client.post(client.at.newOrder, order, { keys: next, head })).status).toBe(201);
    const closed = await client.post(client.kid, { status: "deactivated" }, { keys: next, head });
    expect(closed.body.status).toBe("deactivated");
    expect(typeOf(await client.post(client.at.newOrder, order, { keys: next, head }))).toEqual([403, "unauthorized"]);
    await boss.call(certificateClients.delete, { ...at, client: "ends" });
    expect((await fetch(made.address)).status).toBe(404);
    const { items } = await boss.call(certificateClients.list, at);
    expect(items.map(({ name }) => name)).not.toContain("ends");
    expect(items.find(({ name }) => name === "rules")).toMatchObject({ accounts: 2, kind: "acme", prove: false });
  }, 60_000);

  test("a certificate that needs a yes: the order waits, goes on after it, and the renewal does not ask again", async () => {
    const { items } = await boss.call(contract.authorities.list, at);
    const authority = items.find(({ kind }) => kind === "intermediate")!.id;
    const steps = [{ approvers: [], needed: 1 }];
    await boss.call(certificateProfiles.create, { ...at, body: { name: "careful", authority, steps } });
    const client = await (async () => {
      const made = await program("careful one", { profile: "careful" });
      return acmeClient(made.address, made);
    })();
    await client.register();
    const { placed, done } = await (async () => {
      const placed = await client.order("till.shop.internal");
      const { csr } = await client.request(["till.shop.internal"]);
      return { placed, done: await client.post(placed.body.finalize, { csr }) };
    })();
    expect(done.body).toMatchObject({ status: "processing" });
    const [open] = (await boss.call(requests.list, { query: {} })).items;
    expect(open).toMatchObject({ kind: "certificate", requester: { name: "careful one" } });
    await boss.call(requests.review, { ...at, request: open!.id, body: { decision: "approve" } });
    const place = placed.headers.get("location")!;
    const { body } = await client.post(place);
    expect(body.status).toBe("valid");
    expect(await verified((await client.post(body.certificate)).body)).toBe("OK");
    expect((await client.issue("till.shop.internal")).done.body.status).toBe("valid");
    expect(await named("till.shop.internal")).toMatchObject([{ version: 2 }]);
    // Another account of the same program is somebody else, and has to ask.
    const refused = await client.order("till2.shop.internal");
    const { csr } = await client.request(["till2.shop.internal"]);
    await client.post(refused.body.finalize, { csr });
    const [second] = (await boss.call(requests.list, { query: {} })).items;
    await boss.call(requests.review, { ...at, request: second!.id, body: { decision: "refuse" } });
    expect((await client.post(refused.headers.get("location")!)).body).toMatchObject({
      status: "invalid",
      error: { detail: "Nobody said yes to this certificate." },
    });
  }, 60_000);
});

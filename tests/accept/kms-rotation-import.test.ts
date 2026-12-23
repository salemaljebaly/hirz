import { afterAll, beforeAll, expect, test } from "bun:test";
import { createPrivateKey, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { contract, type KeyKind, keyFacts, keyKindNames, type Route } from "@hirz/contracts";
import { $ } from "bun";
import { sql } from "drizzle-orm";
import type { ProjectKeys } from "../../apps/api/src/core/keys";
import { dueKeys, materialPlace } from "../../apps/api/src/modules/keys/engine";
import { plant } from "../support/canaries";
import { scratch } from "../support/scratch";
import { type Client, owner, refused, type TestServer, testServer } from "../support/server";

const { keys, projects, audit } = contract;
const at = { project: "shop" };
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
const text = (words: string) => Buffer.from(words).toString("base64");
const make = (name: string, kind: KeyKind, more = {}) =>
  boss.call(keys.create, { ...at, body: { name, kind, ...more } });
const encrypt = (key: string, words = "card 4242") =>
  boss.call(keys.encrypt, { ...at, key, body: { text: text(words), context: "order 7" } });
const decrypt = (key: string, ciphertext: string) =>
  boss.call(keys.decrypt, { ...at, key, body: { ciphertext, context: "order 7" } });
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const usesOf = (use: string) => keyKindNames.filter((kind) => keyFacts(kind).use === use);

test("old ciphertext still opens after many rotations, for every algorithm", async () => {
  for (const kind of usesOf("encrypt")) {
    const key = `old-${kind}`;
    await make(key, kind);
    const old = [(await encrypt(key, "first")).ciphertext];
    for (const words of ["second", "third"]) {
      await boss.call(keys.rotate, { ...at, key, body: {} });
      old.push((await encrypt(key, words)).ciphertext);
    }
    expect(old.map((it) => it.split(":")[1])).toEqual(["1", "2", "3"]);
    const opened = await Promise.all(old.map((it) => decrypt(key, it)));
    expect(opened.map(({ text }) => Buffer.from(text, "base64").toString())).toEqual(["first", "second", "third"]);
    // The version cannot be changed from outside to have another key tried on it.
    expect((await refused(decrypt(key, old[0]!.replace(":1:", ":2:")))).code).toBe("invalid_request");
  }
}, 60_000);
test("old signatures and codes stay right after a rotation", async () => {
  const body = { message: text("pay 5") };
  await make("signs", "ecdsa-p256");
  await make("codes", "hmac-sha256");
  const { signature } = await boss.call(keys.sign, { ...at, key: "signs", body });
  const { mac } = await boss.call(keys.mac, { ...at, key: "codes", body });
  const before = await boss.call(keys.publicKey, { ...at, key: "signs" });
  for (const key of ["signs", "codes"]) await boss.call(keys.rotate, { ...at, key, body: {} });
  const verify = (more = {}) => boss.call(keys.verify, { ...at, key: "signs", body: { ...body, signature, ...more } });
  expect(await verify()).toEqual({ valid: true, version: 1 });
  expect(await verify({ version: 2 })).toEqual({ valid: false, version: null });
  expect((await boss.call(keys.verifyMac, { ...at, key: "codes", body: { ...body, mac } })).version).toBe(1);
  const after = await boss.call(keys.publicKey, { ...at, key: "signs" });
  expect(after.pem).not.toBe(before.pem);
  expect((await boss.call(keys.publicKey, { ...at, key: "signs", query: { version: 1 } })).pem).toBe(before.pem);
});
test("a version that is off opens nothing, and re-encrypting moves on without showing the text", async () => {
  await make("moves", "aes-256-gcm");
  const { ciphertext } = await encrypt("moves");
  await boss.call(keys.rotate, { ...at, key: "moves", body: {} });
  const moved = await boss.call(keys.reencrypt, {
    ...{ ...at, key: "moves" },
    body: { ciphertext, context: "order 7" },
  });
  expect(moved.version).toBe(2);
  expect(JSON.stringify(moved)).not.toContain(text("card 4242"));
  const turn = (version: string, state: "on" | "off") =>
    boss.call(keys.version, { ...at, key: "moves", version, body: { state } });
  await turn("1", "off");
  expect((await refused(decrypt("moves", ciphertext))).message).toContain("turned off");
  expect((await decrypt("moves", moved.ciphertext)).text).toBe(text("card 4242"));
  expect((await refused(turn("2", "off"))).code).toBe("conflict");
  await turn("1", "on");
  expect((await decrypt("moves", ciphertext)).text).toBe(text("card 4242"));
  // To another key, for another purpose.
  await make("moved-to", "chacha20-poly1305");
  const other = await boss.call(keys.reencrypt, {
    ...{ ...at, key: "moves" },
    body: { ciphertext, context: "order 7", to: "moved-to", newContext: "order 8" },
  });
  const opened = await boss.call(keys.decrypt, {
    ...{ ...at, key: "moved-to" },
    body: { ciphertext: other.ciphertext, context: "order 8" },
  });
  expect(opened.text).toBe(text("card 4242"));
});

const run = (statement: ReturnType<typeof sql>) => server.services.system.execute(statement);
const late = (column: "next_rotation_at" | "remove_at", name: string) =>
  run(sql`update kms_keys set ${sql.identifier(column)} = now() - interval '1 minute' where name = ${name}`);
test("a key gets its new version on time, once, also when two workers look", async () => {
  await make("timed", "aes-256-gcm", { rotateDays: 30 });
  const { ciphertext } = await encrypt("timed");
  await dueKeys(server.services);
  expect((await boss.call(keys.get, { ...at, key: "timed" })).version).toBe(1);
  await late("next_rotation_at", "timed");
  await Promise.all([dueKeys(server.services), dueKeys(server.services)]);
  const { version, nextRotationAt } = await boss.call(keys.get, { ...at, key: "timed" });
  expect(version).toBe(2);
  expect(new Date(nextRotationAt!).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  expect((await decrypt("timed", ciphertext)).version).toBe(1);
  const { items } = await boss.call(audit.list, { query: { action: "keys.rotate", limit: 1 } });
  expect(items[0]).toMatchObject({ target: "timed", action: "keys.rotate" });
});
test("a key that was used very often gets a new version before it is unsafe", async () => {
  await make("busy", "aes-256-gcm");
  await run(
    sql`update kms_versions v set uses = ${2 ** 31 + 1} from kms_keys k where k.id = v.key_id and k.name = 'busy'`,
  );
  await dueKeys(server.services);
  expect((await boss.call(keys.get, { ...at, key: "busy" })).version).toBe(2);
});
test("a deleted key works nowhere at once, can be kept, and in the end is gone with everything", async () => {
  await make("leaves", "aes-256-gcm");
  const { ciphertext } = await encrypt("leaves");
  const gone = await boss.call(keys.delete, { ...at, key: "leaves", query: { days: 7 } });
  expect(gone.state).toBe("removing");
  expect((await refused(decrypt("leaves", ciphertext))).message).toContain("being deleted");
  expect((await refused(encrypt("leaves"))).code).toBe("conflict");
  await dueKeys(server.services);
  await boss.call(keys.restore, { ...at, key: "leaves" });
  expect((await decrypt("leaves", ciphertext)).text).toBe(text("card 4242"));
  expect((await refused(boss.call(keys.delete, { ...at, key: "leaves", query: { days: 1 } }))).status).toBe(400);
  await boss.call(keys.delete, { ...at, key: "leaves", query: { days: 7 } });
  await late("remove_at", "leaves");
  await dueKeys(server.services);
  expect((await refused(boss.call(keys.get, { ...at, key: "leaves" }))).status).toBe(404);
  // A new key with the old name is another key.
  await make("leaves", "aes-256-gcm");
  expect((await refused(decrypt("leaves", ciphertext))).status).toBe(400);
  const { items } = await boss.call(audit.list, { query: { action: "keys.erase", limit: 1 } });
  expect(items[0]).toMatchObject({ target: "leaves" });
});

const openssl = async (what: string, ...args: string[]) => {
  const folder = scratch("hirz-openssl");
  const file = `${folder}/key.pem`;
  await $`openssl ${what} -out ${file} ${args}`.quiet();
  return plant(readFileSync(file, "utf8"));
};
const pem: Partial<Record<KeyKind, [string, ...string[]]>> = {
  ed25519: ["genpkey", "-algorithm", "ed25519"],
  "ecdsa-p256": ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256"],
  "ecdsa-p384": ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-384"],
  "ecdsa-p521": ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-521"],
  "ecdsa-secp256k1": ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:secp256k1"],
  "rsa-pss-2048": ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"],
  "rsa-pkcs1-3072": ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:3072"],
  "rsa-oaep-4096": ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:4096"],
};
test.each(Object.entries(pem) as [KeyKind, [string, ...string[]]][])(
  "a key that OpenSSL made works here: %s",
  async (kind, args) => {
    const material = await openssl(...args);
    const key = `own-${kind}`;
    const made = await make(key, kind, { material, exportable: true });
    expect(made.versions[0]!.origin).toBe("imported");
    const folder = scratch("hirz-openssl");
    const own = `${folder}/own.pem`;
    writeFileSync(own, material);
    const derived = await $`openssl pkey -in ${own} -pubout`.quiet().text();
    const { pem: ours } = await boss.call(keys.publicKey, { ...at, key });
    expect(ours.trim()).toBe(derived.trim());
    // It leaves as the same key, because it was allowed to.
    const out = await boss.call(keys.export, { ...at, key, body: {} });
    writeFileSync(own, out.material);
    expect((await $`openssl pkey -in ${own} -pubout`.quiet().text()).trim()).toBe(derived.trim());
    if (keyFacts(kind).use === "sign") {
      const body = { message: text("pay 5") };
      const { signature } = await boss.call(keys.sign, { ...at, key, body });
      expect((await boss.call(keys.verify, { ...at, key, body: { ...body, signature } })).valid).toBe(true);
    } else {
      // What others encrypted with the public key alone opens here.
      writeFileSync(`${folder}/public.pem`, ours);
      writeFileSync(`${folder}/text`, "from outside");
      const sealed =
        await $`openssl pkeyutl -encrypt -pubin -inkey ${folder}/public.pem -in ${folder}/text -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -pkeyopt rsa_mgf1_md:sha256`
          .quiet()
          .arrayBuffer();
      const ciphertext = `hirz:1:${Buffer.from(sealed).toString("base64")}`;
      expect((await boss.call(keys.decrypt, { ...at, key, body: { ciphertext } })).text).toBe(text("from outside"));
    }
  },
);
test("the older forms of PEM are read, and whatever does not fit is told without repeating it", async () => {
  const ec = await openssl("ecparam", "-genkey", "-noout", "-name", "prime256v1");
  expect(ec).toContain("BEGIN EC PRIVATE KEY");
  await make("sec1", "ecdsa-p256", { material: ec });
  const rsa = await openssl("genrsa", "-traditional", "2048");
  expect(rsa).toContain("BEGIN RSA PRIVATE KEY");
  await make("pkcs1", "rsa-pkcs1-2048", { material: rsa });

  const locked = createPrivateKey(ec).export({
    ...{ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "a passphrase" },
  }) as string;
  const small = await openssl("genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:1024");
  const publicOnly = (await boss.call(keys.publicKey, { ...at, key: "sec1" })).pem;
  const raw = (bytes: number) => randomBytes(bytes).toString("base64");
  const wrongs: [KeyKind, string, string][] = [
    ["ecdsa-p256", locked, "passphrase"],
    ["ecdsa-p384", ec, "P-384"],
    ["ed25519", ec, "Ed25519"],
    ["rsa-pss-3072", rsa, "3072"],
    ["rsa-pss-2048", small, "2048"],
    ["ecdsa-p256", publicOnly, ""],
    ["ecdsa-p256", raw(32), "PEM"],
    ["aes-256-gcm", ec, "base64"],
    ["aes-256-gcm", raw(16), "32"],
    ["aes-128-gcm", raw(32), "16"],
    ["hmac-sha256", raw(4), "bytes"],
  ];
  for (const [kind, material, says] of wrongs) {
    const answer = await refused(make("wrong", kind, { material }));
    expect({ kind, code: answer.code, message: answer.message }).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining(says),
    });
    expect(`${answer.message}${JSON.stringify(answer.details)}`).not.toContain(material.split("\n")[1] ?? material);
  }
  expect((await refused(boss.call(keys.get, { ...at, key: "wrong" }))).status).toBe(404);
});
test("a symmetric key comes and goes as the same bytes, and a new version can be brought too", async () => {
  const [first, second] = [plant(randomBytes(32).toString("base64")), plant(randomBytes(32).toString("base64"))];
  await make("own-aes", "aes-256-gcm", { material: first, exportable: true });
  const { ciphertext } = await encrypt("own-aes");
  await boss.call(keys.rotate, { ...at, key: "own-aes", body: { material: second } });
  const out = (version?: number) => boss.call(keys.export, { ...at, key: "own-aes", body: version ? { version } : {} });
  expect([(await out(1)).material, (await out()).material]).toEqual([first, second]);
  // Anybody with the key can open it, so it is ordinary AES-GCM: nonce, text, tag.
  const sealed = Buffer.from(ciphertext.split(":")[2]!, "base64");
  const aes = await crypto.subtle.importKey("raw", Buffer.from(first, "base64"), "AES-GCM", false, ["decrypt"]);
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData: Buffer.from("order 7") },
    aes,
    sealed.subarray(12),
  );
  expect(Buffer.from(opened).toString()).toBe("card 4242");
  // Taken back is taken back for ever.
  await boss.call(keys.update, { ...at, key: "own-aes", body: { exportable: false } });
  expect((await refused(out())).code).toBe("protected");
  const back = boss.call(keys.update, { ...at, key: "own-aes", body: { exportable: true as never } });
  expect((await refused(back)).status).toBe(400);
});

/** The key in every form that it could leave in. */
async function formsOf(name: string) {
  const { rows } = await run(sql`select k.id, k.org_id, k.project_id, v.version, v.sealed
    from kms_keys k join kms_versions v on v.key_id = k.id where k.name = ${name}`);
  const forms: string[] = [];
  for (const row of rows as { id: string; org_id: string; project_id: string; version: number; sealed: Buffer }[]) {
    const ring = await ringOf(row.org_id, row.project_id);
    const material = ring.open(row.sealed, materialPlace(row.id, row.version));
    // The end of PKCS #8 is the public half, so only the numbers that are secret are looked for.
    const parts = material.length > 64 ? [] : [material];
    if (!parts.length) {
      const jwk = createPrivateKey({ key: material, format: "der", type: "pkcs8" }).export({ format: "jwk" });
      for (const part of ["d", "p", "q", "dp", "dq", "qi"] as const)
        if (jwk[part]) parts.push(Buffer.from(jwk[part], "base64url"));
    }
    for (const part of parts)
      for (const encoding of ["hex", "base64", "base64url", "latin1"] as const) {
        // From the middle, so padding and line breaks do not hide it.
        const whole = part.subarray(0, part.length - (part.length % 3)).toString(encoding);
        forms.push(whole.slice(0, 40), whole.slice(-40));
      }
  }
  return forms;
}
const ringOf = (org: string, project: string) =>
  server.services.keys.project(server.services.system, org, project) as Promise<ProjectKeys>;

test("a key that may not be exported leaves by no route, for nobody", async () => {
  const names = ["stays-aes", "stays-rsa", "stays-ec"];
  await make("stays-aes", "aes-256-gcm");
  await make("stays-rsa", "rsa-pss-2048");
  await make("stays-ec", "ecdsa-p256", { material: await openssl(...pem["ecdsa-p256"]!) });
  const forms = (await Promise.all(names.map(formsOf))).flat();
  expect(forms.length).toBeGreaterThan(50);
  const seen: string[] = [];
  const look = (from: string, answer: string) => {
    for (const form of forms) if (answer.includes(form)) throw new Error(`${from} gave the key away`);
    seen.push(from);
  };
  const { ciphertext } = await encrypt("stays-aes");
  const message = text("x");
  const bodies: Record<string, object> = {
    encrypt: { text: message },
    decrypt: { ciphertext, context: "order 7" },
    reencrypt: { ciphertext, context: "order 7" },
    sign: { message },
    verify: { message, signature: message },
    mac: { message },
    "verify-mac": { message, mac: message },
    rotate: {},
    export: {},
    "data-key": {},
  };
  const project = await boss.call(projects.get, at);
  const values: Record<string, string> = {
    project: "shop",
    organization: boss.organization.id,
    environment: "dev",
    version: "1",
    member: boss.person.id,
    user: boss.person.id,
  };
  const ask = async (client: Client, route: Route, key: string) => {
    const path = route.path.replace(/\{(\w+)\}/g, (_, name) => (name === "key" ? key : (values[name] ?? project.id)));
    const last = route.path.split("/").at(-1)!;
    const query = route.query && route.method === "GET" ? "?limit=100" : "";
    const response = await client.fetch(path + query, {
      method: route.method,
      ...(route.body && { body: bodies[last] ?? {} }),
    });
    look(`${route.method} ${route.path}`, await response.text());
    return response.status;
  };
  const all = Object.values(contract).flatMap((group) => Object.values(group) as Route[]);
  for (const key of names) {
    for (const route of all.filter(({ path, method }) => path.includes("/keys/{key}") && method !== "DELETE")) {
      const status = await ask(boss, route, key);
      if (route.path.endsWith("/export")) expect(status).toBe(409);
    }
    // Nor may it become exportable, by any way of asking.
    for (const exportable of [true, "true", 1])
      expect(
        (await boss.fetch(`/v1/projects/shop/keys/${key}`, { method: "PATCH", body: { exportable } })).status,
      ).toBe(400);
  }
  // Everything else that can be read, such as lists, the audit log and exports of projects.
  const readable = all.filter(({ path, method }) => method === "GET" && !path.includes("/keys/{key}"));
  for (const route of readable.filter(({ path }) => !/stream|events\/live/.test(path))) await ask(boss, route, "");
  expect(seen.length).toBeGreaterThan(100);
  expect(seen).toContain("POST /v1/projects/{project}/keys/{key}/export");
  // Not in the database either.
  const { rows: tables } = await run(sql`select tablename from pg_tables where schemaname = 'public'`);
  for (const { tablename } of tables as { tablename: string }[]) {
    const { rows } = await run(sql`select to_jsonb(t)::text as row from ${sql.identifier(tablename)} t`);
    look(tablename, rows.map(({ row }) => row).join("\n"));
  }
}, 60_000);

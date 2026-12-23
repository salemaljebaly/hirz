import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { contract, type KeyKind, keyFacts, keyKindNames, longestText } from "@hirz/contracts";
import {
  type Algorithm,
  type AlgorithmName,
  algorithms,
  CannotOpen,
  type Hash,
  type Signed,
  type Signer,
} from "@hirz/crypto";
import { $ } from "bun";
import { importJWK, type JWK, jwtVerify } from "jose";
import { plant } from "../support/canaries";
import { signedIn } from "../support/cli";
import { scratch } from "../support/scratch";
import { Client, join, owner, refused, type TestServer, testServer } from "../support/server";
import { hex, type Vector, wycheproof } from "../support/vectors";

describe("the vectors of Wycheproof", () => {
  let read: Awaited<ReturnType<typeof wycheproof>>;
  beforeAll(async () => {
    read = await wycheproof();
  });
  const seen = new Set<string>();
  /** Every case ends the way that the file says. Where it says that both are fine, both are. */
  const all = async (name: AlgorithmName, file: string, tried: (group: any, one: Vector) => boolean | undefined) => {
    const { testGroups } = await read(file);
    let count = 0;
    for (const group of testGroups)
      for (const one of group.tests) {
        const right = tried(group, one);
        if (right === undefined) continue;
        count++;
        if (one.result !== "acceptable")
          expect({ file, id: one.tcId, about: one.comment, right }).toMatchObject({ right: one.result === "valid" });
      }
    expect({ file, some: count > 0 }).toEqual({ file, some: true });
    seen.add(name);
    return count;
  };
  const opens = (work: () => Buffer, text: string) => {
    try {
      return work().equals(hex(text));
    } catch (error) {
      if (error instanceof CannotOpen) return false;
      throw error;
    }
  };

  test.each([
    ["aes-256-gcm", "aes_gcm", "256"],
    ["aes-128-gcm", "aes_gcm", "128"],
    ["chacha20-poly1305", "chacha20_poly1305", "256"],
  ] as const)("%s", async (name, file, bits) => {
    await all(name, file, (group, one) => {
      // We make every nonce ourselves, and always of this size.
      if (`${group.keySize}` !== bits || `${group.ivSize}` !== "96" || `${group.tagSize}` !== "128") return;
      const sealed = Buffer.concat([hex(one.iv!), hex(one.ct!), hex(one.tag!)]);
      return opens(() => algorithms[name].decrypt(hex(one.key!), sealed, hex(one.aad!)), one.msg!);
    });
  });
  test.each([2048, 3072, 4096] as const)("rsa-oaep-%i", async (bits) => {
    const name = `rsa-oaep-${bits}` as const;
    await all(name, `rsa_oaep_${bits}_sha256_mgf1sha256`, (group, one) => {
      const key = algorithms[name].read(hex(group.privateKeyPkcs8));
      return opens(() => algorithms[name].decrypt(key, hex(one.ct!), hex(one.label!)), one.msg!);
    });
  });

  const signature = async (name: AlgorithmName, file: string, hash: Hash) => {
    const it = algorithms[name];
    if (it.use !== "sign") throw new Error(name);
    const right = (what: Signed, group: any, one: Vector) =>
      it.verify(hex(group.publicKeyDer), what, hash, hex(one.sig!));
    await all(name, file, (group, one) => right({ message: hex(one.msg!) }, group, one));
    if (it.takesDigest)
      await all(name, file, (group, one) =>
        right({ digest: createHash(hash).update(hex(one.msg!)).digest() }, group, one),
      );
  };
  test("ed25519", () => signature("ed25519", "ed25519", "sha512"));
  test.each([
    ["ecdsa-p256", "ecdsa_secp256r1_sha256", "sha256"],
    ["ecdsa-p384", "ecdsa_secp384r1_sha384", "sha384"],
    ["ecdsa-p521", "ecdsa_secp521r1_sha512", "sha512"],
    ["ecdsa-secp256k1", "ecdsa_secp256k1_sha256", "sha256"],
  ] as const)("%s", signature);
  /** The same signatures as two numbers side by side, which is how JWTs and browsers write them. */
  test.each([
    ["ecdsa-p256", "ecdsa_secp256r1_sha256_p1363"],
    ["ecdsa-p384", "ecdsa_secp384r1_sha384_p1363"],
    ["ecdsa-p521", "ecdsa_secp521r1_sha512_p1363"],
    ["ecdsa-secp256k1", "ecdsa_secp256k1_sha256_p1363"],
  ] as const)("%s, written raw", (name, file) => {
    const it: Signer = algorithms[name];
    return all(name, file, (group, one) => {
      try {
        return it.verify(hex(group.publicKeyDer), { message: hex(one.msg!) }, it.hashes[0]!, it.raw!.to(hex(one.sig!)));
      } catch {
        return false;
      }
    });
  });
  test.each([
    ["rsa-pss-2048", "rsa_pss_2048_sha256_mgf1_32", "sha256"],
    ["rsa-pss-2048", "rsa_pss_2048_sha384_mgf1_48", "sha384"],
    ["rsa-pss-3072", "rsa_pss_3072_sha256_mgf1_32", "sha256"],
    ["rsa-pss-4096", "rsa_pss_4096_sha256_mgf1_32", "sha256"],
    ["rsa-pss-4096", "rsa_pss_4096_sha384_mgf1_48", "sha384"],
    ["rsa-pss-4096", "rsa_pss_4096_sha512_mgf1_64", "sha512"],
    ...([2048, 3072, 4096] as const).flatMap((bits) =>
      (["sha256", "sha384", "sha512"] as const).map(
        (hash) => [`rsa-pkcs1-${bits}`, `rsa_signature_${bits}_${hash}`, hash] as const,
      ),
    ),
  ] as const)("%s, %s", signature);
  test.each([2048, 3072, 4096] as const)("rsa-pkcs1-%i makes the signature that the file has", async (bits) => {
    const it = algorithms[`rsa-pkcs1-${bits}`];
    await all(`rsa-pkcs1-${bits}`, `rsa_pkcs1_${bits}_sig_gen`, (group, one) => {
      const hash = group.sha.toLowerCase().replace("-", "") as Hash;
      if (!it.hashes.includes(hash)) return;
      // Some keys in there are of a kind that nobody should make any more, and none of them gets in.
      if (group.privateKey.publicExponent !== "010001") {
        expect(() => it.read(hex(group.privateKeyPkcs8))).toThrow("but not an RSA key");
        return;
      }
      const key = it.read(hex(group.privateKeyPkcs8));
      const digest = createHash(hash).update(hex(one.msg!)).digest();
      return (
        it.sign(key, { message: hex(one.msg!) }, hash).equals(hex(one.sig!)) &&
        it.sign(key, { digest }, hash).equals(hex(one.sig!))
      );
    });
  });
  test.each(["sha256", "sha384", "sha512"] as const)("hmac-%s", async (hash) => {
    await all(`hmac-${hash}`, `hmac_${hash}`, (group, one) =>
      group.tagSize === Number(hash.slice(3))
        ? algorithms[`hmac-${hash}`].mac(hex(one.key!), hex(one.msg!)).equals(hex(one.tag!))
        : undefined,
    );
  });
  test("are there for every algorithm that is offered", () => {
    expect([...seen].sort()).toEqual(
      // Those against quantum computers have vectors of NIST, in their own test.
      Object.keys(algorithms)
        .filter((kind) => !kind.startsWith("ml-"))
        .sort(),
    );
  });
});

describe("over HTTP", () => {
  const { keys, projects, audit } = contract;
  const at = { project: "shop" };
  let server: TestServer;
  let boss: Awaited<ReturnType<typeof owner>>;
  const text = (words: string) => Buffer.from(words).toString("base64");
  const words = (from: string) => Buffer.from(from, "base64").toString("utf8");
  const make = (name: string, kind: KeyKind, more = {}) =>
    boss.call(keys.create, { ...at, body: { name, kind, ...more } });
  beforeAll(async () => {
    server = await testServer();
    boss = await owner(server, "Boss");
    await boss.call(projects.create, { body: { name: "Shop" } });
  });
  afterAll(() => server.stop());

  test("what every algorithm can do is written the same in the contract and in the code", () => {
    expect(Object.keys(algorithms).sort()).toEqual([...keyKindNames].sort());
    for (const name of keyKindNames) {
      const [facts, it] = [keyFacts(name), algorithms[name] as Algorithm];
      expect({ name, use: facts.use, public: !!facts.public }).toEqual({ name, use: it.use, public: !!it.publicKey });
      if (it.use === "encrypt") expect(facts.most).toBe(it.most);
      if (it.use === "sign") expect([facts.hashes ?? [], !!facts.digest]).toEqual([it.hashes, it.takesDigest]);
    }
  });
  test.each(keyKindNames.filter((kind) => keyFacts(kind).use === "encrypt"))("%s encrypts and opens", async (kind) => {
    const key = `enc-${kind}`;
    const made = await make(key, kind);
    expect(made).toMatchObject({ name: key, use: "encrypt", version: 1, exportable: false, state: "on" });
    const { ciphertext, version } = await boss.call(keys.encrypt, {
      ...at,
      key,
      body: { text: text("card 4242"), context: "order 7" },
    });
    expect([version, ciphertext.startsWith("hirz:1:")]).toEqual([1, true]);
    const open = (body: { ciphertext: string; context?: string }) => boss.call(keys.decrypt, { ...at, key, body });
    expect(words((await open({ ciphertext, context: "order 7" })).text)).toBe("card 4242");
    // Nothing tells which of the things was wrong.
    const flipped = ciphertext.slice(0, -6) + (ciphertext.at(-6) === "A" ? "B" : "A") + ciphertext.slice(-5);
    const wrongs = [
      await refused(open({ ciphertext, context: "order 8" })),
      await refused(open({ ciphertext })),
      await refused(open({ ciphertext: flipped, context: "order 7" })),
      await refused(open({ ciphertext: "hirz:1:AAAA", context: "order 7" })),
    ];
    expect(new Set(wrongs.map(({ status, message }) => `${status} ${message}`)).size).toBe(1);
    expect(wrongs[0]!.status).toBe(400);
    expect((await refused(open({ ciphertext: ciphertext.replace(":1:", ":2:"), context: "order 7" }))).status).toBe(
      404,
    );
  });
  test("a data key comes open and sealed, and only sealed when that is enough", async () => {
    const { key, ciphertext } = await boss.call(keys.dataKey, { ...at, key: "enc-aes-256-gcm", body: { bytes: 64 } });
    expect(Buffer.from(key!, "base64")).toHaveLength(64);
    const opened = await boss.call(keys.decrypt, { ...at, key: "enc-aes-256-gcm", body: { ciphertext } });
    expect(opened.text).toBe(key!);
    const other = await boss.call(keys.dataKey, { ...at, key: "enc-aes-256-gcm", body: { sealedOnly: true } });
    expect(other.key).toBeNull();
  });
  test("a megabyte fits, and one byte more is told apart from a key that is too small", async () => {
    const big = Buffer.alloc(longestText, 7).toString("base64");
    const { ciphertext } = await boss.call(keys.encrypt, { ...at, key: "enc-aes-256-gcm", body: { text: big } });
    expect((await boss.call(keys.decrypt, { ...at, key: "enc-aes-256-gcm", body: { ciphertext } })).text).toBe(big);
    const more = Buffer.alloc(longestText + 1).toString("base64");
    expect((await refused(boss.call(keys.encrypt, { ...at, key: "enc-aes-256-gcm", body: { text: more } }))).code).toBe(
      "invalid_request",
    );
    const long = refused(
      boss.call(keys.encrypt, { ...at, key: "enc-rsa-oaep-2048", body: { text: text("x".repeat(191)) } }),
    );
    expect((await long).message).toContain("190 bytes at most");
  });

  test.each(keyKindNames.filter((kind) => keyFacts(kind).use === "sign" && !kind.startsWith("ml-")))(
    "%s signs, and anybody can check it with the public key alone",
    async (kind) => {
      const key = `sig-${kind}`;
      await make(key, kind);
      const { pem, jwk } = await boss.call(keys.publicKey, { ...at, key });
      const message = text("pay 5 to Mona");
      const { hashes = [undefined], digest } = keyFacts(kind);
      for (const hash of hashes) {
        const { signature } = await boss.call(keys.sign, { ...at, key, body: { message, hash } });
        const check = (body: object) => boss.call(keys.verify, { ...at, key, body: { signature, hash, ...body } });
        expect(await check({ message })).toEqual({ valid: true, version: 1 });
        expect(await check({ message: text("pay 9 to Mona") })).toEqual({ valid: false, version: null });
        if (digest) {
          const hashed = createHash(hash!).update("pay 5 to Mona").digest("base64");
          expect((await check({ digest: hashed })).valid).toBe(true);
          const other = await boss.call(keys.sign, { ...at, key, body: { digest: hashed, hash } });
          expect((await check({ message, signature: other.signature })).valid).toBe(true);
          expect((await refused(check({ digest: text("short") }))).code).toBe("invalid_request");
        } else
          expect((await refused(check({ digest: Buffer.alloc(32).toString("base64") }))).code).toBe("invalid_request");
        expect(await opensslChecks(kind, pem, "pay 5 to Mona", Buffer.from(signature, "base64"), hash)).toBe(true);
        expect(await opensslChecks(kind, pem, "pay 6 to Mona", Buffer.from(signature, "base64"), hash)).toBe(false);
      }
      expect(jwk).toHaveProperty("kty");
    },
  );
  test("a JWT that a key signed is a JWT for everybody else", async () => {
    for (const [kind, alg] of [
      ["ecdsa-p256", "ES256"],
      ["ecdsa-p384", "ES384"],
      ["ecdsa-p521", "ES512"],
      ["ed25519", "EdDSA"],
      ["rsa-pkcs1-2048", "RS256"],
      ["rsa-pss-2048", "PS256"],
    ] as const) {
      const key = `sig-${kind}`;
      const part = (it: object) => Buffer.from(JSON.stringify(it)).toString("base64url");
      const head = `${part({ alg })}.${part({ sub: "mona" })}`;
      const { signature } = await boss.call(keys.sign, { ...at, key, body: { message: text(head), format: "raw" } });
      const token = `${head}.${Buffer.from(signature, "base64").toString("base64url")}`;
      const { jwk } = await boss.call(keys.publicKey, { ...at, key });
      const { payload } = await jwtVerify(token, await importJWK(jwk as JWK, alg));
      expect(payload.sub).toBe("mona");
      const raw = { message: text(head), signature, format: "raw" as const };
      expect((await boss.call(keys.verify, { ...at, key, body: raw })).valid).toBe(true);
      const broken = { ...raw, signature: signature.slice(0, 40) };
      expect((await boss.call(keys.verify, { ...at, key, body: broken })).valid).toBe(false);
    }
  });
  test.each(keyKindNames.filter((kind) => keyFacts(kind).use === "mac"))(
    "%s makes a code and checks it",
    async (kind) => {
      const key = kind;
      await make(key, kind);
      const { mac } = await boss.call(keys.mac, { ...at, key, body: { message: text("hello") } });
      const check = (body: { message: string; mac: string }) => boss.call(keys.verifyMac, { ...at, key, body });
      expect(await check({ message: text("hello"), mac })).toEqual({ valid: true, version: 1 });
      expect((await check({ message: text("hullo"), mac })).valid).toBe(false);
      expect((await check({ message: text("hello"), mac: mac.slice(0, 8) })).valid).toBe(false);
    },
  );
  test("a key does the one thing that it is for", async () => {
    const body = { message: text("x") };
    for (const work of [
      () => boss.call(keys.sign, { ...at, key: "enc-aes-256-gcm", body }),
      () => boss.call(keys.encrypt, { ...at, key: "sig-ed25519", body: { text: text("x") } }),
      () => boss.call(keys.mac, { ...at, key: "sig-ed25519", body }),
      () => boss.call(keys.publicKey, { ...at, key: "hmac-sha256" }),
      () => boss.call(keys.sign, { ...at, key: "sig-ecdsa-p256", body: { ...body, hash: "sha512" } }),
      () => boss.call(keys.sign, { ...at, key: "sig-ed25519", body: { ...body, digest: text("x") } }),
      () => boss.call(keys.sign, { ...at, key: "sig-ed25519", body: {} }),
    ])
      expect((await refused(work())).code).toBe("invalid_request");
  });

  test("rights are for one key and for one kind of work, and a rule for an environment gives no key", async () => {
    const mona = await join(server, boss, "Mona");
    let given: string | undefined;
    const grant = async (rules: object[]) => {
      if (given) await boss.call(projects.revoke, { ...at, grant: given });
      const body = { principal: { kind: "user" as const, id: mona.person.id }, rules: rules as never };
      given = (await boss.call(projects.grant, { ...at, body })).id;
    };
    const body = { text: text("x") };
    const one = "enc-aes-256-gcm";
    await grant([{ effect: "allow", actions: ["project.read", "keys.encrypt"], names: ["enc-aes-*"] }]);
    const { ciphertext } = await mona.call(keys.encrypt, { ...at, key: one, body });
    expect((await refused(mona.call(keys.decrypt, { ...at, key: one, body: { ciphertext } }))).status).toBe(403);
    expect((await refused(mona.call(keys.encrypt, { ...at, key: "enc-chacha20-poly1305", body }))).status).toBe(404);
    expect((await refused(mona.call(keys.list, at))).status).toBe(403);
    await grant([
      { effect: "allow", actions: ["project.read"] },
      { effect: "allow", actions: ["*"], environments: ["dev"] },
    ]);
    expect((await refused(mona.call(keys.encrypt, { ...at, key: one, body }))).status).toBe(404);
    expect((await mona.call(keys.list, at)).items).toEqual([]);
    await grant([
      { effect: "allow", actions: ["*"] },
      { effect: "deny", actions: ["keys.*"], names: ["enc-*"] },
    ]);
    const { items } = await mona.call(keys.list, at);
    expect(items.map(({ name }) => name).filter((name) => name.startsWith("enc-"))).toEqual([]);
    expect(items.length).toBeGreaterThan(5);
    // A key cannot be renamed into a name that one may not touch, nor made there.
    expect(
      (await refused(mona.call(keys.update, { ...at, key: "sig-ed25519", body: { name: "enc-mine" } }))).status,
    ).toBe(403);
    expect((await refused(mona.call(keys.create, { ...at, body: { name: "enc-mine" } }))).status).toBe(403);
    // Moving something to another key needs the right to put it there.
    await grant([{ effect: "allow", actions: ["project.read", "keys.decrypt"] }]);
    const move = { ciphertext, to: "enc-chacha20-poly1305" };
    expect((await refused(mona.call(keys.reencrypt, { ...at, key: one, body: move }))).status).toBe(404);
    await grant([{ effect: "allow", actions: ["project.read", "keys.decrypt", "keys.read"] }]);
    expect((await refused(mona.call(keys.reencrypt, { ...at, key: one, body: move }))).status).toBe(403);
    // Another organisation sees nothing at all.
    const other = await owner(server, "Other");
    await other.call(projects.create, { body: { name: "Shop" } });
    expect((await refused(other.call(keys.encrypt, { ...at, key: one, body }))).status).toBe(404);
    const { id } = await boss.call(keys.get, { ...at, key: one });
    expect((await refused(other.call(keys.encrypt, { ...at, key: id, body }))).status).toBe(404);
  });
  test("an agent that was given no values decrypts and signs nothing", async () => {
    const start = (values: boolean) =>
      boss.call(contract.agents.create, { body: { name: "Helper", days: 1, values, changes: true } as never });
    const { ciphertext } = await boss.call(keys.encrypt, { ...at, key: "enc-aes-256-gcm", body: { text: text("x") } });
    const agent = new Client(server.url);
    agent.token = (await start(false)).token;
    expect(
      (await refused(agent.call(keys.decrypt, { ...at, key: "enc-aes-256-gcm", body: { ciphertext } }))).status,
    ).toBe(403);
    expect((await agent.call(keys.list, at)).items.length).toBeGreaterThan(5);
    agent.token = (await start(true)).token;
    const sign = { ...at, key: "sig-ed25519", body: { message: text("x") } };
    expect((await refused(agent.call(keys.sign, sign))).code).toBe("confirmation_needed");
    expect((await refused(agent.call(keys.export, { ...at, key: "sig-ed25519", body: {} }))).status).toBe(403);
  });
  test("every use is in the audit log with the key and its version, and without what was encrypted", async () => {
    const secret = plant("the words that nobody may see");
    const { ciphertext } = await boss.call(keys.encrypt, {
      ...at,
      key: "enc-aes-256-gcm",
      body: { text: text(secret) },
    });
    await boss.call(keys.decrypt, { ...at, key: "enc-aes-256-gcm", body: { ciphertext } });
    const { items } = await boss.call(audit.list, { query: { limit: 2 } });
    expect(items.map(({ action, target }) => [action, target])).toEqual([
      ["keys.decrypt", "enc-aes-256-gcm"],
      ["keys.encrypt", "enc-aes-256-gcm"],
    ]);
    expect(items[0]!.details).toMatchObject({ version: 1 });
    expect(JSON.stringify(items)).not.toContain(text(secret));
  });
  test("uses are counted", async () => {
    await make("counted", "aes-256-gcm");
    for (let i = 0; i < 5; i++) await boss.call(keys.encrypt, { ...at, key: "counted", body: { text: text("x") } });
    let uses = 0;
    for (let i = 0; i < 40 && uses < 5; i++) {
      await Bun.sleep(250);
      uses = (await boss.call(keys.get, { ...at, key: "counted" })).versions[0]!.uses;
    }
    expect(uses).toBe(5);
  });
});

test("the command line encrypts, signs and checks files, and shows nothing that nobody asked for", async () => {
  const server = await testServer();
  try {
    const boss = await owner(server, "Boss");
    const cli = await signedIn(server, boss);
    const file = (name: string) => `${cli.folder}/${name}`;
    for (const [name, kind] of [
      ["cards", "aes-256-gcm"],
      ["releases", "ecdsa-p256"],
      ["letters", "ed25519"],
    ] as const)
      await boss.call(contract.keys.create, { project: cli.project.slug, body: { name, kind } });
    expect((await cli.run(["key", "list"])).out).toContain("ECDSA P-256");

    const content = Buffer.from([0, 255, 10, 13, 200, 1]);
    writeFileSync(file("card"), content);
    const { out: sealed, code } = await cli.run(["key", "encrypt", "cards", "card", "--context", "order 7"]);
    expect([code, sealed.startsWith("hirz:1:")]).toEqual([0, true]);
    writeFileSync(file("card.hirz"), sealed);
    const open = ["key", "decrypt", "cards", "card.hirz", "--context", "order 7"];
    expect(await cli.run(open)).toMatchObject({ code: 2, out: "" });
    writeFileSync(file("open"), "was here", { mode: 0o644 });
    expect((await cli.run([...open, "--out", "open"])).code).toBe(0);
    expect(readFileSync(file("open"))).toEqual(content);
    expect(statSync(file("open")).mode & 0o777).toBe(0o600);
    expect((await cli.run(["key", "decrypt", "cards", "card.hirz", "--reveal"])).code).not.toBe(0);

    // Larger than a request may be: only its hash travels.
    writeFileSync(file("app.tar"), Buffer.alloc(3 * longestText, 5));
    const { out: signature } = await cli.run(["key", "sign", "releases", "app.tar"]);
    const check = (name: string) => cli.run(["key", "verify", "releases", name, "--signature", signature.trim()]);
    expect(await check("app.tar")).toMatchObject({ code: 0, out: "Right, signed with version 1.\n" });
    expect(await check("card")).toMatchObject({ code: 1, out: "Wrong.\n" });
    writeFileSync(file("key.pem"), (await cli.run(["key", "public", "releases"])).out);
    writeFileSync(file("app.sig"), Buffer.from(signature, "base64"));
    const openssl =
      await $`openssl dgst -sha256 -verify ${file("key.pem")} -signature ${file("app.sig")} ${file("app.tar")}`.text();
    expect(openssl.trim()).toBe("Verified OK");
    expect(await cli.run(["key", "sign", "letters", "app.tar"])).toMatchObject({ code: 2, out: "" });
    expect((await cli.run(["key", "sign", "letters"], "hello")).code).toBe(0);
    for (const wrong of [
      ["key", "fly"],
      ["key", "sign"],
      ["key", "verify", "releases", "card"],
      ["key", "sign", "releases", "nothing-here"],
    ])
      expect((await cli.run(wrong)).code).toBe(2);
  } finally {
    await server.stop();
  }
}, 60_000);

/** Whether OpenSSL says the same as we do, with nothing but the public key. */
async function opensslChecks(kind: KeyKind, pem: string, message: string, signature: Buffer, hash?: string) {
  const folder = scratch("hirz-openssl");
  const file = (name: string, content: string | Buffer) => {
    writeFileSync(`${folder}/${name}`, content);
    return `${folder}/${name}`;
  };
  const [key, said, signed] = [file("key.pem", pem), file("message", message), file("signature", signature)];
  const more =
    kind === "ed25519"
      ? ["-rawin"]
      : [
          "-rawin",
          "-digest",
          hash!,
          ...(kind.startsWith("rsa-pss")
            ? ["-pkeyopt", "rsa_padding_mode:pss", "-pkeyopt", "rsa_pss_saltlen:digest"]
            : []),
        ];
  const { exitCode } = await $`openssl pkeyutl -verify -pubin -inkey ${key} -sigfile ${signed} -in ${said} ${more}`
    .quiet()
    .nothrow();
  return exitCode === 0;
}

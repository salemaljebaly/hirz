import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Authority, newPair } from "@hirz/certificates";
import { contract } from "@hirz/contracts";
import { localRootKey, newKey } from "@hirz/crypto";
import { kmipClients, organizations, serverAuthorities } from "@hirz/db";
import {
  bytes,
  date,
  encode,
  enumeration,
  Fields,
  type Item,
  integer,
  type Operation,
  operations,
  states,
  structure,
  tags,
  text,
} from "@hirz/kmip";
import { $ } from "bun";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { Keys } from "../../apps/api/src/core/keys";
import { kmipAuthority } from "../../apps/api/src/modules/kmip/authority";
import { serveKmip } from "../../apps/api/src/modules/kmip/server";
import { plant } from "../support/canaries";
import { container } from "../support/container";
import { samples } from "../support/guide";
import { aes, attribute, uid, Wire } from "../support/kmip";
import { scratch } from "../support/scratch";
import { owner, refused, type TestServer, testServer } from "../support/server";

const { kmip, projects, keys, audit } = contract;
const at = { project: "shop" };
const folder = scratch("kmip");
// The user of a container reads its files here.
chmodSync(folder, 0o755);
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let door: Awaited<ReturnType<typeof serveKmip>>;
beforeAll(async () => {
  server = await testServer({ HIRZ_KMIP_PORT: "5696", HIRZ_KMIP_NAMES: "kms.test,localhost,127.0.0.1" });
  door = await serveKmip(server.services, 0);
  boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(async () => {
  await door.stop();
  await server.stop();
}, 60_000);

/** A client with its three files, the way a person takes them from the dashboard. */
async function client(name: string) {
  const made = await boss.call(kmip.create, { ...at, body: { name } });
  const file = (kind: string, text: string) => {
    const path = join(folder, `${name}-${kind}.pem`);
    writeFileSync(path, text, { mode: 0o644 });
    return path;
  };
  return {
    ...made,
    files: {
      cert: file("certificate", made.certificate),
      key: file("key", made.key!),
      both: file("both", made.certificate + made.key),
      ca: file("authority", made.authority),
    },
  };
}

for (const version of ["1.0", "1.1", "1.2", "1.3", "1.4", "2.0"])
  test(`PyKMIP keeps its keys here with KMIP ${version}`, async () => {
    const { files } = await client(`py-${version.replace(".", "-")}`);
    const config = join(folder, "none.conf");
    writeFileSync(config, "[client]\n");
    const asked = JSON.stringify({ version, host: "localhost", port: door.port, config, ...files });
    const story =
      await $`uv run --no-project --quiet --python 3.13 --with pykmip==0.11.0 python -I ${join(import.meta.dir, "../support/kmip-story.py")} ${asked}`
        .quiet()
        .nothrow();
    if (story.exitCode) throw new Error(story.stderr.toString().slice(-3000));
    const seen = JSON.parse(story.stdout.toString());
    for (const secret of [seen.material, seen.mac_key]) if (secret) plant(secret);
    expect(seen).toMatchObject({
      ...{ found: true, not_found: [], early: "PERMISSION_DENIED", twice: "PERMISSION_DENIED" },
      ...{ length: 256, again: true, brought: "000102030405060708090a0b0c0d0e0f", both: true, one: 1, second: true },
      ...{ alive: "PERMISSION_DENIED", after: true, gone: "ITEM_NOT_FOUND", vendor: "Hirz", operations: 20 },
      versions: ["2.1", "2.0", "1.4", "1.3", "1.2", "1.1", "1.0"],
    });
    expect(seen.material).toMatch(/^[0-9a-f]{64}$/);
    expect(seen.attributes).toContain("Cryptographic Usage Mask");
    expect(seen.some).toEqual([
      ["Cryptographic Length", "256"],
      ["State", "State.ACTIVE"],
      ["Name", expect.stringContaining(`disk ${version}`)],
    ]);
    if (seen.mac) {
      expect(seen).toMatchObject({
        opened: "attack at dawn",
        changed: "CRYPTOGRAPHIC_FAILURE",
        cbc: "FEATURE_NOT_SUPPORTED",
      });
      expect(seen.mac).toBe(createHmac("sha256", Buffer.from(seen.mac_key, "hex")).update("pay 5").digest("hex"));
    }
    if (version === "2.0") expect(seen).toMatchObject({ sensitive: "PERMISSION_DENIED", back: "PERMISSION_DENIED" });
    else expect(seen).toMatchObject({ renamed: true, nameless: [], rekeyed: true, moved: true });
  }, 120_000);

const enter = (files: Parameters<typeof Wire.open>[1]) => Wire.open(door.port, files);
const revoke = (id: string, code: number) => [
  uid(id),
  structure("revocationReason", enumeration("revocationReasonCode", code)),
];
const materialIn = (payload: Fields) =>
  payload.in("symmetricKey").in("keyBlock").in("keyValue").bytes("keyMaterial")!.toString("hex");

test("nobody gets in without a certificate of ours, and one that was taken back ends at once", async () => {
  const mine = await client("gate");
  const stranger = await Authority.make("Hirz KMIP", "rsa-3072");
  const forged = await newPair("ecdsa-p256");
  const files = {
    authority: mine.authority,
    certificate: stranger.sign({ name: "gate", days: 5, for: "client", key: forged.publicKey }),
    key: forged.key,
  };
  await expect(enter({ authority: mine.authority })).rejects.toThrow();
  await expect(enter(files)).rejects.toThrow();
  // The certificate of the server is signed by the same authority, and is no client.
  await expect(enter({ ...files, authority: files.certificate })).rejects.toThrow();

  const wire = await enter(mine);
  const id = await wire.key();
  const renewed = await boss.call(kmip.renew, { ...at, client: mine.id, body: {} });
  const second = await enter(renewed);
  expect((await second.one("get", [uid(id)])).refused).toBeUndefined();
  expect((await wire.one("get", [uid(id)])).refused).toBeUndefined();
  const last = await boss.call(kmip.renew, { ...at, client: mine.id, body: { endOthers: true } });
  expect((await wire.one("get", [uid(id)])).refused).toBe("authenticationNotSuccessful");
  await expect(second.ask([["get", [uid(id)]]])).resolves.toMatchObject([{ refused: "authenticationNotSuccessful" }]);
  await expect(wire.one("query")).rejects.toThrow("closed");

  const third = await enter(last);
  const [listed] = (await boss.call(kmip.list, at)).items.filter(({ name }) => name === "gate");
  expect(listed).toMatchObject({ keys: 1, lastAddress: "127.0.0.1", lastUsedAt: expect.any(String) });
  expect(await boss.call(kmip.delete, { ...at, client: mine.id })).toEqual({ keys: 1 });
  expect((await third.one("get", [uid(id)])).refused).toBe("authenticationNotSuccessful");
  // The key outlives the client that made it, or the data would go with it.
  expect((await boss.call(keys.get, { ...at, key: id })).kmip).toEqual({ client: null, stage: "active" });
});
test("a certificate can be asked for with a key that never leaves the other side", async () => {
  const [key, request] = [join(folder, "own.key"), join(folder, "own.csr")];
  await $`openssl req -new -newkey rsa:2048 -nodes -keyout ${key} -out ${request} -subj /CN=storage`.quiet();
  const csr = await Bun.file(request).text();
  const made = await boss.call(kmip.create, { ...at, body: { name: "own key", request: csr, days: 30 } });
  expect(made.key).toBeNull();
  const wire = await enter({ ...made, key: await Bun.file(key).text() });
  expect((await wire.one("create", aes)).refused).toBeUndefined();
  const names =
    await $`openssl x509 -noout -subject -ext subjectAltName,extendedKeyUsage < ${Buffer.from(made.certificate)}`
      .quiet()
      .text();
  // What the request says about itself is not taken over.
  expect(names).toContain("CN = own key");
  expect(names).toContain(`URI:urn:hirz:kmip:${made.id}`);
  expect(names).toContain("TLS Web Client Authentication");
  const middle = csr.length / 2;
  const changed = `${csr.slice(0, middle)}${csr[middle] === "A" ? "B" : "A"}${csr.slice(middle + 1)}`;
  for (const wrong of [changed, "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----"])
    expect((await refused(boss.call(kmip.create, { ...at, body: { name: "other", request: wrong } }))).code).toBe(
      "invalid_request",
    );
});
test("a client sees the keys that it made and no others", async () => {
  const [one, two] = [await enter(await client("one")), await enter(await client("two"))];
  const id = await one.key();
  for (const [operation, payload] of [
    ["get", [uid(id)]],
    ["getAttributes", [uid(id)]],
    ["destroy", [uid(id)]],
    ["revoke", revoke(id, 1)],
    ["rekey", [uid(id)]],
    ["encrypt", [uid(id), bytes("data", Buffer.from("x"))]],
  ] as [Operation, Item[]][])
    expect((await two.one(operation, payload)).refused).toBe("itemNotFound");
  expect((await two.one("locate")).payload.items.map(({ tag }) => tag)).toEqual([tags.locatedItems]);
  const own = await boss.call(keys.create, { ...at, body: { name: "ours" } });
  expect((await one.one("get", [uid(own.id)])).refused).toBe("itemNotFound");
});
test("a message can do several things, and stops at the first that fails unless it is told to go on", async () => {
  const wire = await enter(await client("batches"));
  const all: [Operation, Item[]][] = [
    ["create", aes],
    ["activate", []],
    ["get", []],
    ["destroy", []],
    ["getAttributes", [text("attributeName", "State")]],
  ];
  const stopped = await wire.ask(all);
  expect(stopped.map(({ refused }) => refused)).toEqual([undefined, undefined, undefined, "permissionDenied"]);
  const goOn = await wire.ask(all, { header: [enumeration("batchErrorContinuationOption", 1)] });
  expect(goOn.map(({ refused }) => refused)).toEqual([undefined, undefined, undefined, "permissionDenied", undefined]);
  const undo = await wire.ask(all, { header: [enumeration("batchErrorContinuationOption", 3)] });
  expect(undo).toMatchObject([{ refused: "featureNotSupported" }]);
  const small = await wire.ask([all[0]!], { header: [integer("maximumResponseSize", 64)] });
  expect(small).toMatchObject([{ refused: "responseTooLarge" }]);
});
test("what is broken, too long or unknown is refused, and the server goes on", async () => {
  const files = await client("rude");
  const said = async (message: Buffer) => {
    const wire = await enter(files);
    const answer = await wire.send(message);
    wire.socket.destroy();
    return answer && new Fields(new Fields(answer).all("batchItem")[0]).text("resultMessage");
  };
  const head = (length: number, tag: number = tags.requestMessage) => {
    const out = Buffer.alloc(8);
    out.writeUIntBE(tag, 0, 3);
    out[3] = 1;
    out.writeUInt32BE(length, 4);
    return out;
  };
  expect(await said(head(2 ** 32 - 1))).toContain("too long");
  expect(await said(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toContain("does not begin like one");
  expect(await said(head(0))).toContain("protocolVersionMajor is missing");
  let deep: Item = text("comment", "x");
  for (let i = 0; i < 200; i++) deep = structure("requestMessage", deep);
  expect(await said(encode(deep))).toContain("too deep");
  const inner = Buffer.concat([head(16), head(100, tags.requestHeader), Buffer.alloc(8)]);
  expect(await said(inner)).toContain("longer than the message");
  // Changed in any place, a message gets an answer or a goodbye, and never the key of somebody else.
  const good = encode(
    structure(
      "requestMessage",
      structure(
        "requestHeader",
        structure("protocolVersion", integer("protocolVersionMajor", 1), integer("protocolVersionMinor", 4)),
        integer("batchCount", 1),
      ),
      structure("batchItem", enumeration("operation", operations.query), structure("requestPayload")),
    ),
  );
  const wire = { now: await enter(files) };
  for (let i = 8; i < good.length; i++) {
    const bad = Buffer.from(good);
    bad[i]! ^= 1 + (i % 255);
    const answer = await wire.now.send(bad);
    if (!answer || wire.now.socket.destroyed) wire.now = await enter(files);
  }
  const wrong = await wire.now.ask([["query", []]], { version: [3, 0] });
  expect(wrong[0]!.message).toContain("KMIP 3.0 is not spoken here");
  expect(server.logs.some((line) => line.includes('"level":"error"') && line.includes("KMIP"))).toBe(false);
});
test("a key goes through its stages, and each allows what the standard says", async () => {
  const wire = await enter(await client("stages"));
  const state = async (id: string) =>
    new Fields(
      (await wire.one("getAttributes", [uid(id), text("attributeName", "State")])).payload.all("attribute")[0],
    ).enumeration("attributeValue");
  const data = bytes("data", Buffer.from("secret words"));
  const id = (await wire.one("create", aes)).payload.text("uniqueIdentifier")!;
  expect(await state(id)).toBe(states.preActive);
  expect((await wire.one("encrypt", [uid(id), data])).refused).toBe("permissionDenied");
  await wire.one("activate", [uid(id)]);
  const { payload } = await wire.one("encrypt", [uid(id), data]);
  const opens = [uid(id), ...payload.items.filter(({ tag }) => tag !== tags.uniqueIdentifier)];
  await wire.one("revoke", revoke(id, 5));
  expect(await state(id)).toBe(states.deactivated);
  expect((await wire.one("encrypt", [uid(id), data])).refused).toBe("permissionDenied");
  expect((await wire.one("decrypt", opens)).payload.bytes("data")!.toString()).toBe("secret words");
  await wire.one("revoke", revoke(id, 2));
  expect(await state(id)).toBe(states.compromised);
  expect((await wire.one("rekey", [uid(id)])).refused).toBe("permissionDenied");
  await wire.one("destroy", [uid(id)]);
  expect(await state(id)).toBe(states.destroyedCompromised);
  expect((await wire.one("get", [uid(id)])).refused).toBe("itemNotFound");

  // The nonce is ours to choose: the same one twice would give the key away.
  const other = await wire.key();
  const nonce = bytes("ivCounterNonce", Buffer.alloc(12));
  expect((await wire.one("encrypt", [uid(other), data, nonce])).message).toContain("nonce");
  // A date in the future waits, and one in the past counts.
  const dated = async (when: number) => {
    const at = attribute("Activation Date", date("activationDate", new Date(Date.now() + when)));
    const made = await wire.one("create", [aes[0]!, structure("templateAttribute", ...new Fields(aes[1]).items, at)]);
    return state(made.payload.text("uniqueIdentifier")!);
  };
  expect([await dated(3_600_000), await dated(-3_600_000)]).toEqual([states.preActive, states.active]);
});
test("people see these keys beside the others, and what they do counts for the client", async () => {
  const made = await client("shown");
  const wire = await enter(made);
  const name = attribute("Name", structure("name", text("nameValue", "Backups / Nightly"), enumeration("nameType", 1)));
  const id = await wire.key(structure("templateAttribute", name));
  const key = await boss.call(keys.get, { ...at, key: "backups-nightly" });
  expect(key).toMatchObject({ id, kind: "aes-256-gcm", kmip: { client: made.id, stage: "active" }, exportable: true });
  const again = await wire.one("create", [...aes, structure("templateAttribute", name)]);
  expect(again.message).toContain("Name already");
  // Rotating it here would leave the client with half of it.
  expect((await refused(boss.call(keys.rotate, { ...at, key: id, body: {} }))).code).toBe("conflict");
  expect((await refused(boss.call(keys.update, { ...at, key: id, body: { rotateDays: 5 } }))).code).toBe("conflict");

  const { payload } = await wire.one("get", [uid(id)]);
  const material = plant(materialIn(payload));
  const exported = await boss.call(keys.export, { ...at, key: id, body: {} });
  expect(Buffer.from(exported.material, "base64").toString("hex")).toBe(material);
  const turn = (state: "on" | "off") => boss.call(keys.update, { ...at, key: id, body: { state } });
  await turn("off");
  expect((await wire.one("get", [uid(id)])).message).toContain("turned this key off");
  await turn("on");
  expect((await wire.one("get", [uid(id)])).refused).toBeUndefined();
  await wire.one("revoke", revoke(id, 1));
  expect((await refused(boss.call(keys.encrypt, { ...at, key: id, body: { text: "aGk=" } }))).code).toBe("conflict");
  await wire.one("destroy", [uid(id)]);
  expect(await boss.call(keys.get, { ...at, key: id })).toMatchObject({
    state: "removing",
    kmip: { stage: "destroyed" },
  });
  await boss.call(keys.restore, { ...at, key: id });
  expect((await wire.one("get", [uid(id)])).refused).toBeUndefined();

  const { items } = await boss.call(audit.list, { query: { limit: 200 } });
  const its = items.filter(({ actor }) => actor.name === "shown");
  expect(its.map(({ action, outcome }) => `${action} ${outcome}`)).toEqual(
    expect.arrayContaining([
      "keys.create allowed",
      "keys.export allowed",
      "keys.export refused",
      "keys.delete allowed",
    ]),
  );
  expect(its[0]).toMatchObject({ ip: "127.0.0.1", client: "KMIP 1.4" });
});
test("the networks and the end of an organisation count here too", async () => {
  const other = await owner(server, "Other");
  await other.call(projects.create, { body: { name: "Shop" } });
  const made = await other.call(kmip.create, { ...at, body: { name: "far" } });
  const wire = await enter(made);
  const id = await wire.key();
  const { orgId } = (await server.services.system.select().from(kmipClients).where(eq(kmipClients.id, made.id)))[0]!;
  const settle = (change: object) =>
    server.services.system.update(organizations).set(change).where(eq(organizations.id, orgId));
  const [{ settings } = { settings: {} }] = await server.services.system
    .select()
    .from(organizations)
    .where(eq(organizations.id, orgId));
  await settle({ settings: { ...settings, allowedNetworks: ["10.0.0.0/8"] } });
  expect((await wire.one("get", [uid(id)])).message).toContain("network");
  await settle({ settings });
  expect((await wire.one("get", [uid(id)])).refused).toBeUndefined();
  await settle({ state: "suspended", stateReason: "Not paid." });
  expect((await wire.one("get", [uid(id)])).message).toContain("Not paid.");
});
test("the root key moves, and the authority with it", async () => {
  const { services } = server;
  const before = await kmipAuthority(services);
  const [old, next] = [server.rootKey, newKey()];
  const root = localRootKey(next, "next");
  const [held] = await services.system.select().from(serverAuthorities);
  expect(held!.sealed.includes("PRIVATE")).toBe(false);
  const former = localRootKey(Buffer.from(old, "hex"), held!.rootKeyId);
  await services.system
    .transaction(async (tx) => {
      expect(await new Keys(root, former).moveToCurrentRoot(tx)).toBeGreaterThan(1);
      const alone = await kmipAuthority({ system: tx as never, keys: new Keys(root) });
      expect([alone.certificate, alone.key]).toEqual([before.certificate, before.key]);
      tx.rollback();
    })
    .catch((error) => {
      if (!(error instanceof TransactionRollbackError)) throw error;
    });
});

test("MongoDB encrypts itself with a key that it keeps here, and does not start without it", async () => {
  const { files, id } = await client("mongo");
  const data = join(folder, "mongo-data");
  mkdirSync(data);
  chmodSync(data, 0o777);
  const image = "mongodb/mongodb-enterprise-server:8.3-ubi9";
  const args = ["--add-host", "kms.test:host-gateway", "-v", `${folder}:/kmip:ro`, "-v", `${data}:/data/db`];
  const inside = (path: string) => path.replace(folder, "/kmip");
  const [sample] = samples("docs/kmip.md", "sh", "mongod ");
  const command = sample!
    .replace("kms.internal", "kms.test")
    .replace("5696", String(door.port))
    .replace("hirz-kmip-authority.pem", inside(files.ca))
    .replace("orders.pem", inside(files.both))
    .replaceAll("\\\n", " ")
    .trim()
    .split(/\s+/)
    .concat("--bind_ip_all", "--encryptionCipherMode", "AES256-GCM");
  const run = (...more: string[]) =>
    container(image, {
      ...{ port: 27017, args, command: [...command, ...more] },
      ready: async (_, id) => {
        const said = await $`docker exec ${id} mongosh --quiet --eval ${"db.runCommand({ping: 1}).ok"}`
          .quiet()
          .nothrow()
          .text();
        return said.trim() === "1";
      },
    });
  const word = "a-word-that-must-not-lie-on-the-disk";
  const first = await run();
  await first.run(
    "mongosh",
    "--quiet",
    "--eval",
    `db.notes.insertOne({ text: "${word}" }); db.adminCommand({ fsync: 1 })`,
  );
  await $`docker stop ${first.id}`.quiet();
  const [key] = (await boss.call(keys.list, at)).items.filter(({ kmip }) => kmip?.client === id);
  expect(key).toMatchObject({ kind: "aes-256-gcm", kmip: { stage: "active" } });
  const lies = await $`docker run --rm -v ${data}:/data busybox grep -rl ${word} /data`.quiet().nothrow().text();
  // The shell writes down what was typed. That it is found shows that the search works.
  expect(lies.trim().split("\n")).toEqual([expect.stringContaining("/data/.mongodb/mongosh/")]);

  // Its own way to a new key: it makes one here, writes it down and ends.
  await $`docker run --rm ${args} ${image} ${command} --kmipRotateMasterKey`.quiet();
  const both = (await boss.call(keys.list, at)).items.filter(({ kmip }) => kmip?.client === id);
  expect(both.map(({ name }) => name.replace(/-[0-9a-f]{8}$/, ""))).toEqual(["mongo", "mongo"]);
  await boss.call(keys.update, { ...at, key: key!.id, body: { state: "off" } });

  const second = await run("--kmipKeyStatePollingSeconds", "2");
  expect(await second.run("mongosh", "--quiet", "--eval", "db.notes.findOne().text")).toContain(word);
  const last = both.find((one) => one.id !== key!.id)!;
  await boss.call(keys.update, { ...at, key: last.id, body: { state: "off" } });
  const runs = () =>
    $`docker inspect ${second.id}`
      .quiet()
      .nothrow()
      .then(({ exitCode }) => exitCode === 0);
  for (let i = 0; await runs(); i++) {
    if (i > 100) throw new Error("It goes on without its key.");
    await Bun.sleep(200);
  }
  const third = await $`timeout 30 docker run --rm ${args} ${image} ${command}`.quiet().nothrow();
  expect(third.stdout.toString()).toContain("aborting after fassert");
  expect(third.stdout.toString()).toContain("Somebody turned this key off in Hirz");
}, 180_000);

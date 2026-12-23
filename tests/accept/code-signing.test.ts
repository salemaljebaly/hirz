import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { type BodyInput, contract, type KeyKind } from "@hirz/contracts";
import { certificates as rows } from "@hirz/db";
import { $ } from "bun";
import { eq } from "drizzle-orm";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import { zigbuild } from "../../tools/native";
import { commandLine } from "../../tools/release";
import { at, type CertificateTests, certificateServer, openssl, pems, saved, started } from "../support/certificates";
import { until } from "../support/cli";
import { downloads } from "../support/downloads";
import { blocksOf, ran, samples } from "../support/guide";
import { program, signersImage } from "../support/programs";
import { type Client, join, refused } from "../support/server";
import { timeServer } from "../support/time-server";

/**
 * Software gets signed with a key that never leaves the server, and the
 * ordinary programs of others check it: jarsigner, osslsigncode, cosign, GnuPG,
 * Git, rpm and OpenSSL. None of them knows anything of Hirz.
 */
const { certificateProfiles, certificates, keys, requests, tokens } = contract;
let { server, boss } = {} as CertificateTests;
let dev: Awaited<ReturnType<typeof join>>;
let lead: Awaited<ReturnType<typeof join>>;
let folder: string;
let machine: string;
let stop: () => void;

const page = "docs/signing.md";
let time: Awaited<ReturnType<typeof timeServer>>;
const key = (name: string) => ({ ...at, key: name });
const make = (name: string, kind: KeyKind, more: Partial<BodyInput<typeof keys.create>> = {}) =>
  boss.call(keys.create, { ...at, body: { name, kind, ...more } });
const certify = async (name: string) => {
  const { certificate } = await boss.call(certificates.create, {
    ...at,
    body: { profile: "software", key: name, commonName: "Shop Ltd" },
  });
  return certificate!;
};
/** Runs a command on a machine that has the programs of others, and `hirz` as a person downloads it. */
const run = async (command: string, own: Record<string, string> = {}) => {
  const env = Object.entries(own).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
  const child = await $`docker exec ${env} ${machine} sh -c ${command}`.nothrow().quiet();
  return { code: child.exitCode, out: child.stdout.toString() + child.stderr.toString() };
};
const works = async (command: string, own?: Record<string, string>) => {
  const { code, out } = await run(command, own);
  if (code !== 0) throw new Error(`${command} ended with ${code}:\n${out}`);
  return out;
};

/** Runs a part of the page as the reader would, on that machine. */
const follow = async (part: string, where = ".") => {
  const parts = readFileSync(path(import.meta.dir, "../..", page), "utf8").split(/^## /m);
  const blocks = blocksOf(parts.find((one) => one.startsWith(`${part}\n`))!).filter(
    ({ language }) => language === "sh",
  );
  const steps = blocks.map(({ text }) => text.replaceAll("http://timestamp.example.com", time.url)).join("");
  const said = await works(`cd ${where} && set -e\n${steps}`);
  ran(...blocks);
  return said;
};

beforeAll(async () => {
  const [made, image, files] = await Promise.all([certificateServer(), signersImage(), downloads()]);
  ({ server, boss } = made);
  stop = files.stop;
  folder = files.folder;
  time = await timeServer();
  writeFileSync(path(folder, "time.pem"), time.root);
  const { authority } = await started(boss);
  await boss.call(certificateProfiles.create, {
    ...at,
    body: {
      name: "software",
      authority: authority.id,
      usages: ["code"],
      keyKinds: ["rsa-3072", "ecdsa-p256"],
      days: 90,
    },
  });
  [dev, lead] = [await join(server, boss, "Dev"), await join(server, boss, "Lead")];
  const signer = [
    { effect: "allow" as const, actions: ["project.read"] },
    { effect: "allow" as const, actions: ["keys.read", "keys.sign", "certificates.read"] },
  ];
  for (const { id } of [dev.person, lead.person])
    await boss.call(contract.projects.grant, {
      ...at,
      body: { principal: { kind: "user", id }, rules: signer as never },
    });
  const { token } = await dev.call(tokens.create, { body: { name: "Build", days: 1 } });
  mkdirSync(path(folder, "home"));
  await $`cp ${folder}/hirz-linux-x64 ${folder}/hirz && ln -s hirz ${folder}/hirz-gpg`.quiet();
  const env = Object.entries({
    ...{ HIRZ_URL: server.url, HIRZ_PROJECT: at.project, HIRZ_TOKEN: token },
    ...{ HOME: "/work/home", PATH: "/work:/usr/sbin:/usr/bin:/sbin:/bin" },
  }).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
  machine = (
    await $`docker run -d --rm --network host -v ${folder}:/work -w /work ${env} ${image} sleep infinity`.text()
  ).trim();
}, 300_000);
afterAll(async () => {
  if (process.env.KEEP) await new Promise(() => {});
  if (machine) await $`docker rm -f ${machine}`.quiet();
  stop?.();
  time?.stop();
  await server?.stop();
}, 60_000);

describe("a certificate for a key that stays here", () => {
  test("says whose it is, and everybody can follow it to the root", async () => {
    await make("releases", "rsa-pkcs1-3072");
    const issued = await certify("releases");
    expect(issued).toMatchObject({ key: { name: "releases" }, hasKey: false, usages: ["code"], renewDays: 30 });
    const { versions } = await boss.call(certificates.get, { ...at, certificate: issued.id });
    expect(await openssl(versions[0]!)).toBe("OK");
    const { pem } = await boss.call(keys.publicKey, { ...key("releases"), query: {} });
    const own = saved("own.pem", versions[0]!.certificate!);
    expect(await $`openssl x509 -in ${own} -noout -pubkey`.text()).toBe(pem);
    const { items } = await dev.call(keys.signers, at);
    expect(items).toMatchObject([{ name: "releases", version: 1, needsApproval: false }]);
    expect(pems(items[0]!.certificate!)).toEqual(pems(versions[0]!.certificate!));
  });
  test("renews itself, and moves to the newest version of the key", async () => {
    await make("moving", "ecdsa-p256");
    const { id } = await certify("moving");
    await boss.call(keys.rotate, { ...key("moving"), body: {} });
    const signer = async () => (await dev.call(keys.signers, at)).items.find(({ name }) => name === "moving")!;
    // Until then programs go on with the version that has the certificate.
    expect(await signer()).toMatchObject({ version: 1, certificate: expect.any(String) });
    await server.services.system
      .update(rows)
      .set({ nextTryAt: new Date(0) })
      .where(eq(rows.id, id));
    await dueCertificates(server.services);
    expect(await boss.call(certificates.get, { ...at, certificate: id })).toMatchObject({ version: 2, problem: null });
    expect(await signer()).toMatchObject({ version: 2, certificate: expect.any(String) });
  });
  test("can come from an authority elsewhere", async () => {
    await make("bought", "rsa-pkcs1-3072");
    const { request } = await boss.call(keys.certificateRequest, {
      ...key("bought"),
      body: { commonName: "Shop Ltd", organization: "Shop Ltd", country: "LY" },
    });
    const csr = saved("bought.csr", request);
    expect(await $`openssl req -in ${csr} -noout -verify -subject 2>&1`.text()).toContain("CN = Shop Ltd");
    const [ca, caKey, out] = [saved("ca.pem", ""), saved("ca.key", ""), saved("out.pem", "")];
    await $`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${caKey} -out ${ca} -subj /CN=Elsewhere -days 30`.quiet();
    await $`openssl x509 -req -in ${csr} -CA ${ca} -CAkey ${caKey} -days 20 -out ${out}`.quiet();
    const taken = await boss.call(certificates.import, {
      ...at,
      body: { certificate: readFileSync(out, "utf8") + readFileSync(ca, "utf8") },
    });
    expect(taken).toMatchObject({ key: { name: "bought" }, hasKey: false });
    const { items } = await dev.call(keys.signers, at);
    expect(items.find(({ name }) => name === "bought")!.certificate).toContain("BEGIN CERTIFICATE");
  });
  test("is only for keys that programs can use, and for people who may manage them", async () => {
    await make("quantum", "ml-dsa-65");
    expect((await refused(certify("quantum"))).message).toContain("can have no certificate");
    const wish = { profile: "software", key: "releases", commonName: "Dev" };
    expect((await refused(dev.call(certificates.create, { ...at, body: wish }))).status).toBe(403);
  });
});

describe("the programs of others", () => {
  test("jarsigner signs a jar, and Java checks it", async () => {
    writeFileSync(path(folder, "Main.txt"), "hello");
    await works("zip -q shop.jar Main.txt");
    await follow("Java");
    // Java trusts only what it was told to.
    const { items } = await dev.call(keys.signers, at);
    const root = pems(items.find(({ name }) => name === "releases")!.chain).at(-1)!;
    writeFileSync(path(folder, "root.pem"), root);
    for (const name of ["root", "time"])
      await works(
        `keytool -importcert -noprompt -alias ${name} -file ${name}.pem -keystore trust.p12 -storepass password`,
      );
    const said = await works(
      "jarsigner -verify -strict -verbose -certs -keystore trust.p12 -storepass password shop.jar",
    );
    expect(said).toContain("jar verified.");
    expect(said).toContain("CN=Shop Ltd");
    // It outlives the certificate, because a time server said when it was made.
    expect(said).toContain("Timestamped by");
    await works("cp shop.jar broken.jar && echo changed > Main.txt && zip -q broken.jar Main.txt");
    expect((await run("jarsigner -verify -strict broken.jar")).out).toContain("digest error");
  }, 60_000);

  test("osslsigncode signs a program for Windows", async () => {
    await works("cp /usr/lib/x86_64-linux-gnu/wine/x86_64-windows/notepad.exe setup.exe");
    // Without a time server it ends with the certificate, and the person hears so.
    const { out } = await run("cp setup.exe other.exe && hirz sign exe other.exe releases");
    expect(out).toContain("--timestamp");
    expect(await follow("Windows")).toContain("Succeeded");
    const said = await works("osslsigncode verify -CAfile root.pem -TSA-CAfile time.pem -in setup.exe");
    expect(said).toContain("Signature verification: ok");
    expect(said).toContain("Timestamp Server Signature verification: ok");
    expect(said).toContain("CN=Shop Ltd");
  }, 60_000);

  test("OpenSSL, and whatever knows PKCS #11, uses the same module", async () => {
    await make("curve", "ecdsa-p384");
    await make("plain", "ed25519");
    const module = (await works("hirz sign module")).trim();
    const shown = await follow("Another tool");
    for (const name of ["releases", "curve", "plain"]) expect(shown).toContain(`label:      ${name}`);
    writeFileSync(path(folder, "message"), "a message");
    for (const [name, mechanism, check] of [
      ["releases", "SHA256-RSA-PKCS", "openssl dgst -sha256 -verify key.pem -signature made message"],
      ["releases", "SHA512-RSA-PKCS", "openssl dgst -sha512 -verify key.pem -signature made message"],
      ["curve", "ECDSA-SHA384", "openssl dgst -sha384 -verify key.pem -signature made message"],
      ["plain", "EDDSA", "openssl pkeyutl -verify -rawin -pubin -inkey key.pem -sigfile made -in message"],
    ] as const) {
      const { pem } = await boss.call(keys.publicKey, { ...key(name), query: {} });
      writeFileSync(path(folder, "key.pem"), pem);
      const form = mechanism.startsWith("ECDSA") ? "--signature-format openssl" : "";
      const id = new RegExp(`label: +${name}\\n +ID: +(\\w+)`).exec(shown)![1];
      await works(`pkcs11-tool --module ${module} --sign --id ${id} -m ${mechanism} ${form} -i message -o made`);
      expect(await works(check)).toMatch(/Verified OK|Verified Successfully/);
    }
    const wrong = await run(
      `pkcs11-tool --module ${module} --sign --id ${/label: +curve\n +ID: +(\w+)/.exec(shown)![1]} -m ECDSA-SHA256 -i message -o made`,
    );
    expect(wrong.code).not.toBe(0);
  }, 60_000);

  test("GnuPG, Git and rpm check what was signed", async () => {
    const gpg = "gpg --batch --trust-model always";
    for (const name of ["plain", "releases", "curve"]) {
      const owner = `Shop ${name} <${name}@shop.test>`;
      await works(`hirz sign gpg-key ${name} --owner "${owner}" > ${name}.asc && gpg --batch --import ${name}.asc`);
      await works(`hirz-gpg --batch --yes -u hirz://shop/${name} --armor --detach-sign -o message.asc message`);
      expect(await works(`${gpg} --verify message.asc message`)).toContain(`Good signature from "${owner}"`);
      writeFileSync(path(folder, "list"), "- first \nsecond\t\n\nlast\n");
      await works(`hirz-gpg --yes --local-user=hirz://shop/${name} --clearsign list`);
      expect(await works(`${gpg} --verify list.asc`)).toContain("Good signature");
      const other = await run(`sed 's/second/third/' list.asc | ${gpg} --verify`);
      expect(other.out).toContain("BAD signature");
    }
    // Git asks our program to sign and to check, and it hands the checking on to the real one.
    await works("git init -q code && cd code && git config user.name Dev && git config user.email dev@shop.test");
    await follow("Git", "code");
    await works("cd code && git commit -q --allow-empty -m first && git tag -s v1 -m v1");
    expect(readFileSync(path(folder, "code/releases.asc"), "utf8")).toContain("PUBLIC KEY BLOCK");
    expect(await works("cd code && git log -1 --format=%G?")).toMatch(/^[GU]/);
    expect(await works("cd code && git tag -v v1")).toContain("Good signature");

    writeFileSync(
      path(folder, "shop.spec"),
      "Name: shop\nVersion: 1\nRelease: 1\nSummary: Shop\nLicense: Apache-2.0\nBuildArch: noarch\n%description\nShop.\n%files\n",
    );
    await works('rpmbuild --quiet -bb --define "_rpmdir /work" shop.spec');
    await works("mv noarch/shop-1-1.noarch.rpm shop.rpm");
    await follow("Packages for Linux");
    await works("rpmkeys --import releases.asc");
    expect(await works("rpmkeys --checksig -v shop.rpm")).toMatch(/signature.*OK/i);
  }, 120_000);

  test("a program for Windows finds the keys in our provider", async () => {
    await zigbuild(["--release", "-p", "hirz-ksp", "--lib", "--example", "sign", "--target", "x86_64-pc-windows-gnu"]);
    const made = path(import.meta.dir, "../../native/target/x86_64-pc-windows-gnu/release");
    await $`cp ${made}/hirz_ksp.dll ${made}/examples/sign.exe ${folder}`.quiet();
    // The command line for Windows, which the module starts.
    await commandLine("windows-x64", path(folder, "hirz.exe"));
    expect(await works("wine64 hirz.exe sign module windows 2>/dev/null")).toContain("hirz_ksp.dll");
    const message = Buffer.from("a program");
    for (const [name, hash, group] of [
      ["releases", "SHA256", "RSA"],
      ["releases", "SHA512", "RSA"],
      ["curve", "SHA384", "ECDSA"],
    ] as const) {
      const digest = createHash(hash).update(message).digest("hex");
      const said = await works(`wine64 sign.exe hirz_ksp.dll ${name} ${digest} ${hash} 2>/dev/null`, {
        HIRZ_CLI: "Z:\\work\\hirz.exe",
        WINEDEBUG: "-all",
      });
      const read = (word: string) => Buffer.from(new RegExp(`^${word} ([0-9a-f]+)`, "m").exec(said)?.[1] ?? "", "hex");
      expect(said).toContain("key releases RSA");
      expect(said).toContain("key curve ECDSA_P384");
      expect(read("group").toString("utf16le")).toBe(`${group}\0`);
      const { pem } = await boss.call(keys.publicKey, { ...key(name), query: {} });
      const signature = read("signature");
      expect(verify(hash, message, { key: pem, dsaEncoding: "ieee-p1363" }, signature)).toBe(true);
      const jwk = createPublicKey(pem).export({ format: "jwk" });
      const tail = Buffer.from((group === "RSA" ? jwk.n : jwk.y)!, "base64url");
      expect(read("public").subarray(-tail.length)).toEqual(tail);
    }
  }, 240_000);
});

describe("a key that needs a yes", () => {
  const step = () => [{ approvers: [{ kind: "user" as const, id: lead.person.id }], needed: 1 }];
  const digest = { digest: createHash("sha256").update("setup").digest("base64"), hash: "sha256" as const };
  const sign = (who: Client, name = "careful") => who.call(keys.sign, { ...key(name), body: digest });
  const decide = (request: string, decision: "approve" | "refuse", who: Client = lead) =>
    who.call(requests.review, { ...at, request, body: { decision, comment: "" } });
  const ask = (body: BodyInput<typeof keys.askToSign> = { reason: "Version 2.4" }) =>
    dev.call(keys.askToSign, { ...key("careful"), body });

  test("signs nothing before somebody else said it", async () => {
    await make("careful", "rsa-pkcs1-3072", { approval: step() });
    // Its certificate is not what anybody has to say yes to.
    await certify("careful");
    for (const who of [dev, boss, lead])
      expect(await refused(sign(who))).toMatchObject({ status: 403, code: "approval_needed" });
    const { request } = await ask({ reason: "Version 2.4", signatures: 2, hours: 1 });
    expect(await refused(sign(dev))).toMatchObject({ code: "approval_needed" });
    expect((await refused(decide(request, "approve", dev))).status).toBe(403);
    const shown = await lead.call(requests.get, { ...at, request, query: {} });
    expect(shown).toMatchObject({
      ...{ kind: "signing", reason: "Version 2.4", mayReview: true },
      signing: { key: "careful", signatures: 2, hours: 1 },
    });
    await decide(request, "approve");
    expect((await boss.call(keys.permits, key("careful"))).items).toMatchObject([
      { who: "Dev", reason: "Version 2.4", signatures: 2, used: 0 },
    ]);
    // It is for the one who asked, and for as many as were asked for.
    expect((await refused(sign(lead))).code).toBe("approval_needed");
    await sign(dev);
    await sign(dev);
    expect((await refused(sign(dev))).code).toBe("approval_needed");
  });
  test("can be used up only once, however many try at the same time", async () => {
    const { request } = await ask({ reason: "Many", signatures: 3 });
    await decide(request, "approve");
    const tries = await Promise.allSettled(Array.from({ length: 12 }, () => sign(dev)));
    expect(tries.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
  });
  test("a no and a yes that was taken back sign nothing", async () => {
    const no = await ask();
    await decide(no.request, "refuse");
    expect((await refused(sign(dev))).code).toBe("approval_needed");
    const { request } = await ask();
    await decide(request, "approve");
    const [permit] = (await boss.call(keys.permits, key("careful"))).items;
    await boss.call(keys.endPermit, { ...key("careful"), permit: permit!.id });
    expect((await refused(sign(dev))).code).toBe("approval_needed");
  });
  test("has no way around it", async () => {
    // Taking the key out, or handing it to a program that cannot wait, would be one.
    for (const [more, word] of [
      [{ exportable: true }, "takes this key out"],
      [{ kind: "hmac-sha256" as const }, "Only for signing"],
    ] as const)
      expect((await refused(make("around", "ed25519", { approval: step(), ...more }))).message).toContain(word);
    const stranger = [{ approvers: [{ kind: "user" as const, id: crypto.randomUUID() }], needed: 1 }];
    expect((await refused(make("around", "ed25519", { approval: stranger }))).status).toBe(404);
  });
  test("tells every tool so, and lets it go on afterwards", async () => {
    await works(
      "zip -q careful.jar Main.txt && cp /usr/lib/x86_64-linux-gnu/wine/x86_64-windows/notepad.exe careful.exe",
    );
    const cosign = path(await program("cosign"), "cosign");
    await $`cp ${cosign} ${folder}/cosign && ln -sf hirz ${folder}/sigstore-kms-hirz`.quiet();
    const tools = [
      "hirz sign jar careful.jar careful",
      "hirz sign exe careful.exe careful",
      "hirz-gpg --yes -u hirz://shop/careful --detach-sign message",
      "cosign sign-blob --yes --key hirz://shop/careful --use-signing-config=false --tlog-upload=false --bundle message.bundle message",
    ];
    for (const tool of tools) {
      const { code, out } = await run(tool);
      expect(code, tool).not.toBe(0);
      expect(out).toContain("Somebody has to say yes");
    }
    const [asks] = samples(page, "sh", "hirz sign ask");
    const asked = run(
      asks!.replace("releases", "careful").replace("2.4", "2.5").replace("--wait", "--signatures 4 --wait"),
    );
    const waiting = await until(async () => {
      const { items } = await lead.call(requests.list, { query: {} });
      return items.find(({ status, reason }) => status === "open" && reason === "Version 2.5");
    });
    await decide(waiting.id, "approve");
    expect(await asked).toMatchObject({ code: 0, out: expect.stringContaining("You may sign now.") });
    for (const tool of tools) await works(tool);
    const { pem } = await boss.call(keys.publicKey, { ...key("careful"), query: {} });
    writeFileSync(path(folder, "careful.pub"), pem);
    await works("cosign verify-blob --key careful.pub --insecure-ignore-tlog=true --bundle message.bundle message");
    // One yes for each tool, and none is left over.
    expect((await boss.call(keys.permits, key("careful"))).items).toEqual([]);
  }, 180_000);
  test("the audit log says what was signed, by whom and with whose yes", async () => {
    const { items } = await boss.call(contract.audit.list, { query: { action: "keys.sign", limit: 200 } });
    const signed = createHash("sha256").update("setup").digest("hex");
    expect(items.find(({ details }) => details.signed === signed && details.permit)).toMatchObject({
      actor: { name: "Dev" },
      details: { for: expect.any(String) },
    });
  });
});

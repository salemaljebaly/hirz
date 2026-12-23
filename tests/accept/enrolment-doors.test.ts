import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Body, contract } from "@hirz/contracts";
import { certificateOrders, certificateVersions } from "@hirz/db";
import { $ } from "bun";
import { and, eq } from "drizzle-orm";
import { enrol, visiting } from "../../apps/api/src/modules/certificates/clients";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { samplesFor } from "../../apps/web/lib/client-samples";
import { at, certificateServer, openssl, started } from "../support/certificates";
import { until } from "../support/cli";
import { fails } from "../support/customer";
import { runGuide } from "../support/guide";
import { clientsImage, goProgram } from "../support/programs";
import { scratch } from "../support/scratch";
import { secured } from "../support/secured";

const { certificateClients, certificateProfiles, certificates, requests } = contract;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let front: Awaited<ReturnType<typeof secured>>;
let root: string;
beforeAll(async () => {
  // These protocols want HTTPS, which stands in front of the server.
  ({ server, boss } = await certificateServer(async (url) => {
    front = await secured(url);
    return front.url;
  }));
  const made = await started(boss, ["shop.internal"]);
  root = (await boss.call(contract.authorities.get, { ...at, authority: made.root.id })).versions[0]!.certificate!;
  await boss.call(certificateProfiles.create, {
    ...at,
    body: { name: "careful", authority: made.authority.id, steps: [{ approvers: [], needed: 1 }] },
  });
}, 60_000);
afterAll(async () => {
  front?.stop();
  await server?.stop();
}, 30_000);

const program = (
  name: string,
  kind: "est" | "scep" | "windows",
  more: Partial<Body<typeof certificateClients.create>> = {},
) => boss.call(certificateClients.create, { ...at, body: { name, kind, profile: "default", ...more } });
const named = async (name: string) =>
  (await boss.call(certificates.list, { ...at, query: { search: name } })).items.filter((one) => one.name === name);
const verified = (pem: string, chain: string) => openssl({ certificate: pem, chain: pem + chain });
const facts = (pem: string) => {
  const { serialNumber, subjectAltName, publicKey } = new X509Certificate(pem);
  return { serialNumber, subjectAltName, key: publicKey.export({ type: "spki", format: "pem" }).toString() };
};
const run = async (command: string[], folder: string) => {
  const done = await $`${command}`.cwd(folder).quiet().nothrow();
  const said = done.stdout.toString() + done.stderr.toString();
  return {
    code: done.exitCode,
    said,
    pem: () => /-----BEGIN[^-]+-----[^-]+-----END[^-]+-----/.exec(said)?.[0].concat("\n") ?? said,
  };
};
const newKey = (folder: string, name: string) =>
  $`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out ${join(folder, name)}`.quiet();
/** Somebody says yes to the only request that is open. */
const sayYes = async () => {
  const { items } = await boss.call(requests.list, { ...at, query: { state: "open" } });
  expect(items).toHaveLength(1);
  await boss.call(requests.review, { ...at, request: items[0]!.id, body: { decision: "approve" } });
};

describe("EST", () => {
  const estclient = async (address: string, login: { user: string; secret: string }) => {
    const [tool, folder] = [await goProgram("estclient"), scratch("hirz-est")];
    const label = new URL(address).pathname.split("/").at(-1)!;
    const common = ["-server", front.host, "-explicit", front.ca, "-aps", label];
    const signedIn = ["-user", login.user, "-pass", login.secret];
    return {
      folder,
      file: (name: string) => readFileSync(join(folder, name), "utf8"),
      call: (command: string, ...args: string[]) =>
        run([tool, command, ...common, ...(command === "cacerts" ? [] : signedIn), ...args], folder),
    };
  };

  test("estclient enrols, renews with another key, and has a key made for it", async () => {
    const made = await program("router", "est");
    expect(made.address).toStartWith(`${front.url}/.well-known/est/`);
    const { folder, file, call } = await estclient(made.address, made);
    expect(await call("cacerts", "-out", "ca.pem")).toMatchObject({ code: 0 });
    const chain = file("ca.pem");
    expect(facts(chain.slice(chain.lastIndexOf("-----BEGIN"))).serialNumber).toBe(facts(root).serialNumber);

    await newKey(folder, "one.key");
    const names = ["-cn", "router.shop.internal", "-dnsnames", "router.shop.internal"];
    expect(await call("enroll", "-key", "one.key", ...names, "-out", "one.pem")).toMatchObject({ code: 0 });
    expect(await verified(file("one.pem"), chain)).toBe("OK");
    expect(await named("router.shop.internal")).toMatchObject([{ via: "est", version: 1, hasKey: false }]);

    await newKey(folder, "two.key");
    await run([await goProgram("estclient"), "csr", "-key", "two.key", ...names, "-out", "two.csr"], folder);
    expect(
      await call("reenroll", "-certs", "one.pem", "-key", "one.key", "-csr", "two.csr", "-out", "two.pem"),
    ).toMatchObject({ code: 0 });
    expect(facts(file("two.pem"))).not.toMatchObject({ key: facts(file("one.pem")).key });
    expect(await verified(file("two.pem"), chain)).toBe("OK");
    expect(await named("router.shop.internal")).toMatchObject([{ version: 2 }]);

    const weak = ["-cn", "weak.shop.internal", "-dnsnames", "weak.shop.internal"];
    const given = await call("serverkeygen", "-key", "one.key", ...weak, "-out", "weak.pem", "-keyout", "weak.key");
    expect(given).toMatchObject({ code: 0 });
    const own = await $`openssl pkey -in ${join(folder, "weak.key")} -pubout`.text();
    expect(facts(file("weak.pem")).key).toBe(own);
    expect(own).not.toBe(facts(file("one.pem")).key);
  }, 90_000);

  test("a wrong password and a foreign name get nothing, and a rule that asks makes it wait", async () => {
    const made = await program("switch", "est", { profile: "careful" });
    const wrong = await estclient(made.address, { ...made, secret: "wrong" });
    await newKey(wrong.folder, "one.key");
    const names = ["-cn", "switch.shop.internal", "-dnsnames", "switch.shop.internal"];
    expect((await wrong.call("enroll", "-key", "one.key", ...names)).said).toContain("The password is wrong");

    const { folder, call } = await estclient(made.address, made);
    await newKey(folder, "one.key");
    expect((await call("enroll", "-key", "one.key", "-cn", "bank.example")).said).toContain("bank.example");
    await run([await goProgram("estclient"), "csr", "-key", "one.key", ...names, "-out", "one.csr"], folder);
    const ask = (csr = "one.csr") => call("enroll", "-csr", csr, "-out", "one.pem");
    expect((await ask()).said).toContain("Accepted");
    expect((await ask()).said).toContain("Accepted");
    await sayYes();
    expect(await ask()).toMatchObject({ code: 0 });
    expect(await named("switch.shop.internal")).toMatchObject([{ version: 1 }]);

    // The same key again is the same machine. Another key could be anybody who knows the password.
    expect(await ask()).toMatchObject({ code: 0 });
    expect(await named("switch.shop.internal")).toMatchObject([{ version: 2 }]);
    await newKey(folder, "two.key");
    await run([await goProgram("estclient"), "csr", "-key", "two.key", ...names, "-out", "two.csr"], folder);
    expect((await ask("two.csr")).said).toContain("Accepted");
    await sayYes();
  }, 90_000);
});

describe("SCEP", () => {
  /** The program of strongSwan, in a folder that both sides see. */
  const strongswan = async () => {
    const [image, folder] = [await clientsImage(), scratch("hirz-scep")];
    const pki = (...args: string[]) =>
      run(
        ["docker", "run", "--rm", "--network", "host", "-v", `${folder}:/work`, "-w", "/work", image, "pki", ...args],
        folder,
      );
    const key = (name: string) => $`openssl genrsa -out ${join(folder, name)} 2048`.quiet();
    return { folder, pki, key };
  };
  const ask = (address: string, key: string, ...more: string[]) => [
    ...["--scep", "--url", address, "--in", key, "--dn", "CN=phone.shop.internal", "--san", "phone.shop.internal"],
    ...["--cacert-enc", "ca-ra.crt", "--cacert-sig", "ca-ra.crt", "--cacert", "ca-1.crt", "--cacert", "ca.crt"],
    ...["--outform", "pem", "--interval", "1", "--maxpolltime", "20", ...more],
  ];

  const problemOf = async (name: string) => {
    const { items } = await boss.call(certificateClients.list, { ...at });
    return items.find((one) => one.name === name)!.problem?.text;
  };

  test("strongSwan enrols, waits for a yes, and renews with its last certificate", async () => {
    const made = await program("telephone", "scep", { profile: "careful" });
    // It speaks plain HTTP, too: every message is signed and locked by itself.
    const address = made.address.replace(front.url, server.url);
    const { folder, pki, key } = await strongswan();
    expect(await pki("--scepca", "--url", address, "--caout", "ca.crt", "--raout", "ca-ra.crt")).toMatchObject({
      code: 0,
    });
    expect(new X509Certificate(readFileSync(join(folder, "ca.crt"))).toString()).toBe(
      new X509Certificate(root).toString(),
    );
    const chain = ["ca-1.crt", "ca.crt"]
      .map((name) => new X509Certificate(readFileSync(join(folder, name))).toString())
      .join("");

    await key("one.key");
    expect((await pki(...ask(address, "one.key", "--password", "wrong"))).code).not.toBe(0);
    // The protocol has only a number for it. Here it stands in words.
    expect(await problemOf("telephone")).toContain("Without the secret");
    const first = pki(...ask(address, "one.key", "--password", made.secret));
    await until(async () => (await boss.call(requests.list, { ...at, query: { state: "open" } })).items.length, 20);
    await sayYes();
    const one = (await first).pem();
    expect(await verified(one, chain)).toBe("OK");
    expect(await problemOf("telephone")).toBeUndefined();
    expect(await named("phone.shop.internal")).toMatchObject([{ via: "scep", version: 1 }]);

    // Now it needs neither a secret nor a yes: it signs with what it has.
    writeFileSync(join(folder, "one.pem"), one);
    await key("two.key");
    const renewal = ask(address, "two.key", "--cert", "one.pem", "--key", "one.key");
    const two = (await pki(...renewal)).pem();
    expect(facts(two).serialNumber).not.toBe(facts(one).serialNumber);
    expect(await verified(two, chain)).toBe("OK");
    expect(await named("phone.shop.internal")).toMatchObject([{ version: 2 }]);
    // An answer that was lost is given again.
    expect((await pki(...renewal)).pem()).toBe(two);
    expect(await named("phone.shop.internal")).toMatchObject([{ version: 2 }]);

    // It may not take other names with it.
    const other = renewal.map((part) => part.replaceAll("phone.shop", "boss.shop"));
    await key("two.key");
    expect((await pki(...other)).code).not.toBe(0);
    expect(await problemOf("telephone")).toContain("the same names");
  }, 90_000);
});

test("docs/certificate-programs.md: the commands for a device work, and the page of the product shows the same", async () => {
  const page = "docs/certificate-programs.md";
  const image = await clientsImage();
  const [est, scep] = [await program("lab router", "est"), await program("lab printer", "scep")];
  const folder = scratch("hirz-device");
  writeFileSync(join(folder, "https-root.pem"), readFileSync(front.ca));
  const steps = await runGuide(page, {
    part: "Routers, printers and telephones",
    folder,
    programs: { pki: `exec docker run --rm -i --network host -v "$PWD:/work" -w /work ${image} pki "$@"` },
    replace: {
      "https://hirz.example.com/scep/USER --password 'PASSWORD'": `${scep.address} --password '${scep.secret}'`.replace(
        front.url,
        server.url,
      ),
      "https://hirz.example.com/scep/USER": scep.address.replace(front.url, server.url),
      "https://hirz.example.com --label USER": `${front.url} --label ${est.user}`,
      "USER:PASSWORD": `${est.user}:${est.secret}`,
    },
  });
  expect(steps).toBeDefined();
  const chain = ["root-1.crt", "root.crt"]
    .map((name) => new X509Certificate(readFileSync(join(folder, name))).toString())
    .join("");
  expect(await verified(readFileSync(join(folder, "device.crt"), "utf8"), chain)).toBe("OK");
  // The first came through EST, the second through SCEP, each for its own program.
  expect((await named("device.shop.internal")).map(({ via }) => via).sort()).toEqual(["est", "scep"]);

  const shown = { user: "USER", secret: "PASSWORD", name: "device.shop.internal" };
  const text = readFileSync(join(import.meta.dir, "../..", page), "utf8");
  const at = (path: string) => ({ ...shown, address: `https://hirz.example.com/${path}` });
  expect(text).toContain(samplesFor.est.strongswan(at(".well-known/est/USER")));
  expect(text).toContain(samplesFor.scep.strongswan(at("scep/USER")));
  expect(text).toContain(samplesFor.windows.powershell(at("windows/USER/policy")));
}, 90_000);

test("messages that are damaged or make no sense are refused, and never break anything", async () => {
  const [scep, est, windows] = await Promise.all([
    program("odd scep", "scep"),
    program("odd est", "est"),
    program("odd windows", "windows"),
  ]);
  const folder = scratch("hirz-odd");
  await $`openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -subj /CN=odd -days 2`.cwd(folder).quiet();
  const signed =
    await $`openssl cms -sign -binary -nodetach -outform DER -md sha256 -signer c.pem -inkey k.pem -in c.pem`
      .cwd(folder)
      .quiet()
      .then(({ stdout }) => stdout);
  const pieces = [Buffer.alloc(0), Buffer.from("hello"), Buffer.from([0x30, 0x80, 0, 0]), signed];
  // Every place in turn: cut off there, and with one byte changed.
  for (let i = 1; i < signed.length; i += Math.ceil(signed.length / 60)) {
    pieces.push(signed.subarray(0, i));
    pieces.push(Buffer.from(signed.map((byte, at) => (at === i ? byte ^ 0xff : byte))));
  }
  const login = `Basic ${btoa(`${est.user}:${est.secret}`)}`;
  const answers = await Promise.all(
    pieces.flatMap((body) => [
      fetch(`${server.url}/scep/${scep.user}?operation=PKIOperation`, { method: "POST", body: new Uint8Array(body) }),
      fetch(`${server.url}/.well-known/est/${est.user}/simpleenroll`, {
        ...{ method: "POST", body: body.toString("base64") },
        headers: { authorization: login, "content-type": "application/pkcs10" },
      }),
    ]),
  );
  const seen = new Set(answers.map(({ status }) => status));
  for (const status of [200, 500, 502]) expect(seen).not.toContain(status);
  // SOAP wants a 500 around every reason. The reason has to be one of ours.
  const soap = await fetch(`${server.url}/windows/${windows.user}/enroll`, { method: "POST", body: "<a><b></a>" });
  expect(await soap.text()).not.toContain("Something went wrong");
  expect(await named("odd")).toEqual([]);
}, 60_000);

test("knowing the number of a request is not enough to get what it brought", async () => {
  const { user } = await program("two tries", "scep");
  const folder = scratch("hirz-number");
  await newKey(folder, "a.key");
  const request = await $`openssl req -new -key ${join(folder, "a.key")} -subj /CN=number.shop.internal -outform DER`
    .quiet()
    .then(({ stdout }) => new Uint8Array(stdout));
  const ask = (knows: boolean) =>
    visiting(server.services, "scep", user, { ip: "127.0.0.1", client: null }, (visit) =>
      enrol(visit, { request, reference: "a-number", knows, unseen: () => true }),
    );
  expect((await ask(true))?.state).toBe("done");
  expect((await ask(true))?.state).toBe("done");
  expect(await fails(ask(false))).toContain("Without the secret");
}, 30_000);

test("what programs asked for is forgotten when it is over, but never whose certificate it is", async () => {
  const made = await program("forgetful", "est");
  const folder = scratch("hirz-forget");
  const enrol = async (host: string) => {
    const file = `${host}.key`;
    await newKey(folder, file);
    const csr =
      await $`openssl req -new -key ${join(folder, file)} -subj /CN=${host} -addext subjectAltName=DNS:${host} -outform DER`
        .quiet()
        .then(({ stdout }) => stdout.toString("base64"));
    const answer = await fetch(`${made.address}/simpleenroll`, {
      ...{ method: "POST", body: csr, tls: { ca: readFileSync(front.ca, "utf8") } },
      headers: { authorization: `Basic ${btoa(`${made.user}:${made.secret}`)}`, "content-type": "application/pkcs10" },
    });
    expect(answer.status).toBe(200);
  };
  for (const host of ["a.shop.internal", "a.shop.internal", "b.shop.internal"]) await enrol(host);
  const { system } = server.services;
  const mine = eq(certificateOrders.clientId, made.id);
  const left = async () => {
    await cleanUp(server.services);
    return (await system.select().from(certificateOrders).where(mine)).length;
  };
  expect(await left()).toBe(3);
  await system
    .update(certificateOrders)
    .set({ expiresAt: new Date(0) })
    .where(mine);
  // The certificate that the first order got can still be taken back through it.
  expect(await left()).toBe(3);
  const [a] = await named("a.shop.internal");
  const old = and(eq(certificateVersions.certificateId, a!.id), eq(certificateVersions.version, 1));
  await system
    .update(certificateVersions)
    .set({ endsAt: new Date(0) })
    .where(old);
  expect(await left()).toBe(2);
  await enrol("a.shop.internal");
  expect(await named("a.shop.internal")).toMatchObject([{ version: 3 }]);
  const [b] = await named("b.shop.internal");
  await boss.call(certificates.revoke, { ...at, certificate: b!.id, body: {} });
  expect(await left()).toBe(2);
}, 60_000);

describe("Windows", () => {
  /** What Linux computers use to enrol at a Windows server: it speaks to us the way Windows does. */
  const cepces = async (made: { address: string; user: string; secret: string }) => {
    const [image, folder] = [await clientsImage(), scratch("hirz-cepces")];
    const places = `type=Policy\nauth=Anonymous\nendpoint=${made.address}\ncas=/work/front.pem\npoll_interval=1`;
    writeFileSync(join(folder, "cepces.conf"), `[global]\nserver=localhost\n${places}\n[kerberos]\n`);
    writeFileSync(join(folder, "netrc"), `machine localhost login ${made.user} password ${made.secret}\n`);
    writeFileSync(join(folder, "front.pem"), readFileSync(front.ca));
    return async (operation: string, more: Record<string, string> = {}) => {
      const env = Object.entries({ CERTMONGER_OPERATION: operation, NETRC: "/work/netrc", ...more });
      return run(
        [
          ...["docker", "run", "--rm", "--network", "host", "-v", `${folder}:/work`],
          ...["-v", `${folder}/cepces.conf:/etc/cepces/cepces.conf`],
          ...env.flatMap(([name, value]) => ["-e", `${name}=${value}`]),
          ...[image, "/usr/libexec/certmonger/cepces-submit"],
        ],
        folder,
      );
    };
  };
  test("cepces reads the policy, enrols, waits for a yes, and renews", async () => {
    const made = await program("computers", "windows", { profile: "careful" });
    const call = await cepces(made);
    expect(await call("GET-SUPPORTED-TEMPLATES")).toMatchObject({ code: 0, said: "careful\n" });
    const wrong = await cepces({ ...made, secret: "wrong" });
    expect((await wrong("GET-SUPPORTED-TEMPLATES")).said).toContain("401");

    const folder = scratch("hirz-computer");
    const request = async (key: string) => {
      await newKey(folder, key);
      const names = ["-subj", "/CN=pc1.shop.internal", "-addext", "subjectAltName=DNS:pc1.shop.internal"];
      return $`openssl req -new -key ${join(folder, key)} ${names}`.quiet().text();
    };
    const CERTMONGER_CSR = await request("one.key");
    // Certmonger knows 5 as "ask again later", and gives the cookie back then.
    const first = await call("SUBMIT", { CERTMONGER_CSR });
    expect(first).toMatchObject({ code: 5 });
    const CERTMONGER_CA_COOKIE = first.said.trim().split("\n")[1]!;
    expect(await call("POLL", { CERTMONGER_CA_COOKIE })).toMatchObject({ code: 5 });
    await sayYes();
    const got = await call("POLL", { CERTMONGER_CA_COOKIE });
    expect(got).toMatchObject({ code: 0 });
    expect(facts(got.pem()).subjectAltName).toBe("DNS:pc1.shop.internal");
    expect(await named("pc1.shop.internal")).toMatchObject([{ via: "windows", version: 1 }]);

    // The same key again, so nobody is asked.
    const again = await call("SUBMIT", { CERTMONGER_CSR, CERTMONGER_CERTIFICATE: got.pem() });
    expect(again).toMatchObject({ code: 0 });
    expect(facts(again.pem()).serialNumber).not.toBe(facts(got.pem()).serialNumber);
    expect(await named("pc1.shop.internal")).toMatchObject([{ version: 2 }]);
  }, 90_000);

  test("a computer that only says its name gets a certificate, and renews it without the password", async () => {
    const made = await program("office", "windows");
    const folder = scratch("hirz-office");
    const wsse = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
    /** As Windows writes it, with the password in the message. */
    const send = async (request: string, kind: string, password?: string) => {
      const security = `<o:Security xmlns:o="${wsse}"><o:UsernameToken><o:Username>${made.user}</o:Username><o:Password>${password}</o:Password></o:UsernameToken></o:Security>`;
      const answer = await fetch(`${server.url}${new URL(made.address).pathname.replace("policy", "enroll")}`, {
        method: "POST",
        headers: { "content-type": "application/soap+xml; charset=utf-8" },
        body: `<s:Envelope xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Header><a:Action s:mustUnderstand="1">http://schemas.microsoft.com/windows/pki/2009/01/enrollment/RST/wstep</a:Action><a:MessageID>urn:uuid:1</a:MessageID>${password ? security : ""}</s:Header><s:Body><RequestSecurityToken xmlns="http://docs.oasis-open.org/ws-sx/ws-trust/200512"><TokenType>http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3</TokenType><RequestType>http://docs.oasis-open.org/ws-sx/ws-trust/200512/Issue</RequestType><BinarySecurityToken ValueType="${kind}" EncodingType="${wsse}#base64binary" xmlns="${wsse}">${request}</BinarySecurityToken></RequestSecurityToken></s:Body></s:Envelope>`,
      });
      const text = await answer.text();
      const [, certificate] = /#X509v3" EncodingType="[^"]+">([^<]+)</.exec(text) ?? [];
      const der = certificate && Buffer.from(certificate, "base64");
      return { status: answer.status, text, pem: der && new X509Certificate(der).toString() };
    };
    const request = (
      await $`uv run -q --no-project --with cryptography==47.0.0 python tests/support/windows-request.py pc2.shop.internal`.text()
    ).trim();
    const plain = "http://schemas.microsoft.com/windows/pki/2009/01/enrollment#PKCS10";
    expect(await send(request, plain, "wrong")).toMatchObject({ status: 401 });
    const first = await send(request, plain, made.secret);
    expect(first).toMatchObject({ status: 200 });
    expect(facts(first.pem!).subjectAltName).toBe("DNS:pc2.shop.internal");

    // A renewal is signed with the last certificate, and that is enough. We need one whose key is here.
    await newKey(folder, "own.key");
    const own = async (host: string) =>
      $`openssl req -new -key ${join(folder, "own.key")} -subj /CN=${host} -addext subjectAltName=DNS:${host} -outform DER -out ${join(folder, "own.csr")}`.quiet();
    await own("pc3.shop.internal");
    const file = (name: string) => readFileSync(join(folder, name));
    const one = await send(file("own.csr").toString("base64"), plain, made.secret);
    writeFileSync(join(folder, "own.pem"), one.pem!);
    const sign = () =>
      $`openssl cms -sign -binary -nodetach -outform DER -md sha256 -signer own.pem -inkey own.key -in own.csr -out own.p7`
        .cwd(folder)
        .quiet();
    await sign();
    const two = await send(file("own.p7").toString("base64"), `${wsse}#PKCS7`);
    expect(two).toMatchObject({ status: 200 });
    expect(facts(two.pem!).serialNumber).not.toBe(facts(one.pem!).serialNumber);
    expect(await named("pc3.shop.internal")).toMatchObject([{ version: 2 }]);
    await own("boss.shop.internal");
    await sign();
    expect((await send(file("own.p7").toString("base64"), `${wsse}#PKCS7`)).text).toContain("the same names");
    expect((await send("<!DOCTYPE", plain, made.secret)).status).toBe(500);
  }, 60_000);
});

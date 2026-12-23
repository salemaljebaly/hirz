import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { type Context, command } from "../command";
import { exits, Stop, usage } from "../output";
import { publicPgpKey } from "../signing/gpg";
import { moduleFile, ownProgram } from "../signing/module";
import { serve } from "../signing/serve";
import { type Signer, signerNamed, signersOf, titleOf } from "../signing/signers";
import { folderForNow, writePrivate } from "../store";

const { keys, requests } = contract;
type Asked = {
  reason?: string | undefined;
  signatures?: string | undefined;
  hours?: string | undefined;
  wait?: boolean | undefined;
  timestamp?: string | undefined;
  owner?: string | undefined;
};
type Work = (context: Context, args: string[], asked: Asked) => Promise<number | void>;

const number = (name: string, text: string | undefined, usual: number) => {
  if (text === undefined) return usual;
  if (!/^\d{1,4}$/.test(text)) throw usage(`--${name} is a whole number.`);
  return Number(text);
};
async function ask(context: Context, [name]: string[], asked: Asked) {
  if (!name) throw usage('Name the key, as in `hirz sign ask releases --reason "Version 2.4"`.');
  if (!asked.reason) throw usage("Say with --reason what you want to sign. Whoever decides reads it.");
  const { call, out, project } = context;
  const { request } = await call(keys.askToSign, {
    ...{ project, key: name },
    body: {
      reason: asked.reason,
      signatures: number("signatures", asked.signatures, 1),
      hours: number("hours", asked.hours, 8),
    },
  });
  if (asked.wait) {
    out.note("Waiting until somebody says yes.");
    let status = "open";
    while (status === "open") {
      await Bun.sleep(2000);
      ({ status } = await call(requests.get, { project, request, query: {} }));
    }
    if (status !== "approved")
      throw new Stop("Nobody said yes.", "refused", exits.notAllowed, `The request ended as ${status}.`);
  }
  out.print({ request, waiting: !asked.wait }, asked.wait ? "You may sign now." : `The request is ${request}.`);
}

/** Runs a program for signing, and ends with its number. */
async function start(context: Context, args: string[]) {
  const { HIRZ_PROJECT: _, HIRZ_SERVER: __, ...env } = context.env;
  try {
    const own = { ...env, HIRZ_PROJECT: context.project, HIRZ_URL: context.server, ...ownProgram() };
    return await Bun.spawn(args, { stdio: ["inherit", "inherit", "inherit"], env: own }).exited;
  } catch {
    throw new Stop(`${args[0]} is not installed on this machine.`, "no_program", 127);
  }
}
/** The key with the certificate that says to others whose it is. */
async function withCertificate(context: Context, name: string) {
  const signer = await signerNamed(context, name);
  if (!signer.certificate)
    throw new Stop(
      `The key ${signer.name} has no certificate, so nobody could tell whose signature it is.`,
      "no_certificate",
      exits.failed,
      "Open the key under Encryption keys and choose Sign software. It shows how to get one.",
    );
  return { ...signer, certificate: signer.certificate };
}
const untilWhen = (context: Context, timestamp: string | undefined) => {
  if (!timestamp)
    context.out.note(
      "Without --timestamp the signature is good only as long as the certificate is. The authority that made the certificate tells you the address.",
    );
};
/** What the tools take besides: everything after the file goes to them as it is. */
const two = (what: string, [file, name, ...more]: string[]) => {
  if (!file || !name) throw usage(`Write it as \`hirz sign ${what} <file> <key>\`.`);
  return { file, name, more };
};

async function jar(context: Context, args: string[], { timestamp }: Asked) {
  const { file, name, more } = two("jar", args);
  const signer = await withCertificate(context, name);
  const now = folderForNow("hirz-sign");
  try {
    const settings = join(now.folder, "pkcs11.cfg");
    writePrivate(settings, `name = Hirz\nlibrary = ${await moduleFile()}\n`);
    untilWhen(context, timestamp);
    return await start(context, [
      "jarsigner",
      // The program that signs for us asks for no password. jarsigner wants to hear one all the same.
      ...["-keystore", "NONE", "-storetype", "PKCS11", "-storepass", "none"],
      ...["-addprovider", "SunPKCS11", "-providerArg", settings],
      ...(timestamp ? ["-tsa", timestamp] : []),
      ...more,
      ...[file, signer.name],
    ]);
  } finally {
    now.remove();
  }
}

async function exe(context: Context, args: string[], { timestamp }: Asked) {
  const { file, name, more } = two("exe", args);
  const signer = await withCertificate(context, name);
  const now = folderForNow("hirz-sign");
  try {
    const certificates = join(now.folder, "certificates.pem");
    writePrivate(certificates, `${signer.certificate}${signer.chain}`);
    untilWhen(context, timestamp);
    if (process.platform === "win32") {
      const time = timestamp ? ["/tr", timestamp, "/td", "SHA256"] : [];
      const own = ["/csp", "Hirz Key Storage Provider", "/kc", signer.name, "/f", certificates];
      return await start(context, ["signtool", "sign", "/fd", "SHA256", ...own, ...time, ...more, file]);
    }
    const signed = join(now.folder, "signed");
    const code = await start(context, [
      ...["osslsigncode", "sign", "-h", "sha256", "-certs", certificates],
      ...["-pkcs11module", await moduleFile(), "-key", `pkcs11:object=${encodeURIComponent(signer.name)};type=private`],
      ...(timestamp ? ["-ts", timestamp] : []),
      ...more,
      ...["-in", file, "-out", signed],
    ]);
    if (code === 0) await Bun.write(file, Bun.file(signed));
    return code;
  } finally {
    now.remove();
  }
}

async function gpgKey(context: Context, [name]: string[], { owner }: Asked) {
  if (!name || !owner)
    throw usage('Write it as `hirz sign gpg-key <key> --owner "Shop releases <releases@example.com>"`.');
  const made = await publicPgpKey(context, name, owner);
  context.out.print(made, made.text);
}
const list = async (context: Context) => {
  const items = await signersOf(context);
  const row = (one: Signer) => [
    ...[one.name, titleOf(one), String(one.version), one.certificate ? "yes" : "no"],
    one.needsApproval ? "yes" : "no",
  ];
  context.out.print(items, () =>
    context.out.table(items.map(row), ["KEY", "ALGORITHM", "VERSION", "CERTIFICATE", "NEEDS A YES"]),
  );
};
const module: Work = async (context, [kind = "pkcs11"]) => {
  if (kind !== "pkcs11" && kind !== "windows") throw usage("There is pkcs11 and windows.");
  const file = await moduleFile(kind);
  context.out.print({ file }, file);
};

const works: Record<string, Work> = {
  ...{ ask, jar, exe, module, list, serve },
  "gpg-key": gpgKey,
};
export const sign = command({
  name: "sign",
  about: "Sign programs with a key that never leaves the server",
  takes: "[list|ask|jar|exe|gpg-key|module] …",
  options: {
    reason: { type: "string", about: "What you want to sign, for whoever says yes" },
    signatures: { type: "string", about: "How many signatures you need. Usually 1" },
    hours: { type: "string", about: "For how long. Usually 8" },
    wait: { type: "boolean", about: "Wait until somebody has said yes" },
    timestamp: {
      type: "string",
      about: "The time server of your authority, so that signatures outlive the certificate",
    },
    owner: { type: "string", about: "Whose key it is, as a name and an email address" },
  },
  examples: [
    'hirz sign ask releases --reason "Version 2.4" --wait',
    "hirz sign jar shop.jar releases",
    "hirz sign exe setup.exe releases --timestamp http://timestamp.example.com",
    'hirz sign gpg-key releases --owner "Shop releases <releases@example.com>"',
  ],
  run: (context, [what = "list", ...args], options) => {
    const work = works[what];
    if (!work) throw usage(`There is no ${what}. \`hirz sign --help\` lists what there is.`);
    return work(context, args, options);
  },
});

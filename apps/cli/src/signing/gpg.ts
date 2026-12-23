import { basename } from "node:path";
import { canSign, type KeyHash } from "@hirz/contracts";
import { Context } from "../command";
import { exits, Output, put, Stop, usage } from "../output";
import {
  armored,
  certificateOf,
  clearSigned,
  fingerprintOf,
  hashFor,
  type SignHash,
  signature,
  types,
} from "./openpgp";
import { type Signer, signerNamed, signWith, titleOf } from "./signers";

const program = "hirz-gpg";
/** Git, rpm and others start a program for GnuPG that has a name. Ours is the command line itself under a second one. */
export const isGpg = (name: string) => basename(name).replace(/\.exe$/, "") === program;

const address = /^hirz:\/\/(?:([^/]+)\/)?([^/]+)$/;
function placeOf(resource: string) {
  const [, project, key] = address.exec(resource) ?? [];
  if (!key) throw usage("Write the key as hirz://<project>/<key>.");
  return { key, project };
}
async function pgpKey(context: Context, name: string) {
  const signer = await signerNamed(context, name);
  if (!canSign("gpg", signer.kind))
    throw new Stop(
      `GnuPG cannot use a key for ${titleOf(signer)}.`,
      "wrong_kind",
      exits.usage,
      "Take Ed25519, ECDSA P-256 or RSA PKCS #1.",
    );
  const key = { ...signer, publicKey: Buffer.from(signer.publicKey, "base64"), createdAt: new Date(signer.createdAt) };
  return { key, sign: signHash(context, signer) };
}
const signHash =
  (context: Context, signer: Signer): SignHash =>
  (hash, digest) =>
    signWith(context, signer, signer.kind === "ed25519" ? { message: digest } : { digest, hash });

/** The public key that others give to `gpg --import`. */
export async function publicPgpKey(context: Context, name: string, owner: string) {
  const { key, sign } = await pgpKey(context, name);
  const text = armored("PUBLIC KEY BLOCK", await certificateOf(key, owner, sign));
  return { fingerprint: fingerprintOf(key), text };
}

/** What takes a value among the options of gpg that programs use when they sign. */
const withValue = new Set([
  ...["local-user", "default-key", "output", "status-fd", "digest-algo", "pinentry-mode", "passphrase-fd"],
  ...[
    "homedir",
    "comment",
    "passphrase",
    "passphrase-file",
    "logger-fd",
    "compress-algo",
    "options",
    "cert-digest-algo",
  ],
]);
const short: Record<string, string> = {
  ...{ u: "local-user", o: "output", b: "detach-sign", a: "armor", s: "sign", q: "quiet", v: "verbose", t: "textmode" },
  z: "compress",
};
const shortWithValue = new Set(["u", "o", "z"]);
export function read(args: string[]) {
  const options: Record<string, string | true> = {};
  const files: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") {
      files.push(...args.slice(at + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const [name = "", ...value] = arg.slice(2).split("=");
      const known = name === "clear-sign" ? "clearsign" : name;
      options[known] = value.length ? value.join("=") : withValue.has(known) ? (args[++at] ?? "") : true;
    } else if (arg.startsWith("-") && arg !== "-") {
      for (let i = 1; i < arg.length; i++) {
        const letter = arg[i]!;
        const name = short[letter] ?? letter;
        if (!shortWithValue.has(letter)) options[name] = true;
        else {
          options[name] = arg.slice(i + 1) || (args[++at] ?? "");
          break;
        }
      }
    } else files.push(arg);
  }
  return { options, files };
}

async function signNow({ options, files }: ReturnType<typeof read>, resource: string) {
  const { key: name, project } = placeOf(resource);
  const context = new Context(new Output(false, false), project ? { project } : {});
  const { key, sign } = await pgpKey(context, name);
  const wish = String(options["digest-algo"] ?? "").toLowerCase();
  const hash = (["sha256", "sha384", "sha512"] as KeyHash[]).find((one) => one === wish);
  const [file = "-", more] = files;
  if (more !== undefined) throw usage("Sign one file at a time.");
  const input = file === "-" ? Bun.stdin : Bun.file(file);
  if (file !== "-" && !(await Bun.file(file).exists())) throw usage(`There is no file ${file}.`);
  let made: string | Buffer;
  if (options.clearsign) made = await clearSigned(key, await new Response(input.stream()).text(), sign, hash);
  else if (options["detach-sign"]) {
    const bytes = await signature(key, types.binary, input.stream(), sign, { hash });
    made = options.armor ? armored("SIGNATURE", bytes) : bytes;
  } else throw usage("Only --detach-sign and --clearsign work with a key that is in Hirz.");
  const output =
    options.output ?? (file === "-" ? "-" : `${file}.${options.clearsign || options.armor ? "asc" : "sig"}`);
  if (output === "-") await put("stdout", made);
  else await Bun.write(String(output), made);
  const status = options["status-fd"];
  if (status !== undefined) {
    // Git believes a signature only when gpg says these words: how it was made, with what, when, and by whom.
    const kind = options.clearsign ? "C" : "D";
    const algorithm = key.kind.startsWith("rsa") ? 1 : key.kind === "ed25519" ? 22 : 19;
    const number = { sha256: 8, sha384: 9, sha512: 10 }[hashFor(key.kind, hash)];
    const time = Math.floor(Date.now() / 1000);
    await Bun.write(
      Bun.file(Number(status)),
      `\n[GNUPG:] SIG_CREATED ${kind} ${algorithm} ${number} 0${options.clearsign ? 1 : 0} ${time} ${fingerprintOf(key)}\n`,
    );
  }
}

/** Signs when the key is one of ours. Everything else, such as checking a signature, is for the real gpg. */
export async function gpg(args: string[]): Promise<number> {
  const asked = read(args);
  const user = asked.options["local-user"] ?? asked.options["default-key"];
  const signs = ["sign", "detach-sign", "clearsign"].some((name) => asked.options[name]);
  if (!signs || typeof user !== "string" || !user.startsWith("hirz://")) {
    const real = Bun.which("gpg");
    if (!real) {
      await put("stderr", "error GnuPG is not installed on this machine.\n");
      return 127;
    }
    return Bun.spawn([real, ...args], { stdio: ["inherit", "inherit", "inherit"] }).exited;
  }
  try {
    await signNow(asked, user);
    return exits.ok;
  } catch (error) {
    new Output(false, false).problem(error);
    return exits.failed;
  }
}

import { createHash } from "node:crypto";
import { basename } from "node:path";
import { ApiError, contract, type KeyHash, type KeyKind, keyFacts, keyKindNames } from "@hirz/contracts";
import { z } from "zod";
import { Context } from "../command";
import { Output } from "../output";

const { keys } = contract;
const program = "sigstore-kms-hirz";
/**
 * cosign looks for a program with this name when a key is called hirz://… Ours
 * is the command line itself under a second name.
 */
export const isCosign = (name: string) => basename(name).replace(/\.exe$/, "") === program;

/** As Go counts them. */
const hashes: Record<number, KeyHash> = { 5: "sha256", 6: "sha384", 7: "sha512" };
/** What cosign can check. It takes SHA-256 only when a key has a name like ours, hashes before it signs, and expects PKCS #1 of RSA. */
const kinds = keyKindNames.filter((kind) => /^(ecdsa-p256|rsa-pkcs1)/.test(kind));
const options = z.object({
  rpcOptions: z.object({ keyVersion: z.string().nullish() }).nullish(),
  messageOptions: z.object({ digest: z.string().nullish(), hashFunc: z.number().nullish() }).nullish(),
});
const Asked = z.object({
  initOptions: z.object({ keyResourceID: z.string(), hashFunc: z.number() }),
  methodName: z.string(),
  createKey: z.object({ algorithm: z.string() }).nullish(),
  publicKey: z.object({ publicKeyOptions: options.nullish() }).nullish(),
  signMessage: z.object({ signOptions: options.nullish() }).nullish(),
  verifySignature: z.object({ signature: z.string(), verifyOptions: options.nullish() }).nullish(),
});
const base64 = (text: string | Buffer) => Buffer.from(text).toString("base64");

/** `hirz://shop/releases`, or `hirz://releases` for the project of the folder. */
function placeOf(resource: string) {
  const parts = resource.split("/").filter(Boolean);
  const [key, project, ...rest] = parts.reverse();
  if (!key || rest.length) throw new Error("Write the key as hirz://<project>/<key>.");
  return { key, project };
}

async function answer(given: string) {
  const asked = Asked.parse(JSON.parse(given));
  const { key, project: named } = placeOf(asked.initOptions.keyResourceID);
  const context = new Context(new Output(true, false), named ? { project: named } : {});
  const { call } = context;
  const place = () => ({ project: context.project, key });
  const publicKey = async (version?: string | null) =>
    base64((await call(keys.publicKey, { ...place(), query: version ? { version: Number(version) } : {} })).pem);
  /** What is signed or checked. cosign makes the hash itself, or sends the message. */
  const signed = async (given: z.infer<typeof options> | null | undefined) => {
    const { kind } = await call(keys.get, place());
    if (!kinds.includes(kind))
      throw new Error(`cosign cannot use a key for ${keyFacts(kind).title}. It takes ${kinds.join(", ")}.`);
    const { digest, hashFunc } = given?.messageOptions ?? {};
    const hash = hashes[hashFunc ?? asked.initOptions.hashFunc] ?? "sha256";
    if (digest) return { digest, hash };
    const made = createHash(hash);
    for await (const part of Bun.stdin.stream()) made.update(part);
    return { digest: made.digest("base64"), hash };
  };
  switch (asked.methodName) {
    case "defaultAlgorithm":
      return { defaultAlgorithm: { defaultAlgorithm: "ecdsa-p256" } };
    case "supportedAlgorithms":
      return { supportedAlgorithms: { supportedAlgorithms: kinds } };
    case "createKey": {
      const kind = z.enum(kinds as [KeyKind, ...KeyKind[]]).parse(asked.createKey?.algorithm || "ecdsa-p256");
      await call(keys.create, { project: context.project, body: { name: key, kind } }).catch((error) => {
        // The same command again gives the same key.
        if (!(error instanceof ApiError && error.code === "already_exists")) throw error;
      });
      return { createKey: { publicKeyPEM: await publicKey() } };
    }
    case "publicKey":
      return {
        publicKey: { publicKeyPEM: await publicKey(asked.publicKey?.publicKeyOptions?.rpcOptions?.keyVersion) },
      };
    case "signMessage": {
      const { signature } = await call(keys.sign, { ...place(), body: await signed(asked.signMessage?.signOptions) });
      return { signMessage: { signature } };
    }
    case "verifySignature": {
      const { signature = "", verifyOptions } = asked.verifySignature ?? {};
      const body = { ...(await signed(verifyOptions)), signature };
      if (!(await call(keys.verify, { ...place(), body })).valid) throw new Error("The signature is wrong.");
      return { verifySignature: {} };
    }
    default:
      throw new Error(`This version of hirz does not know ${asked.methodName}.`);
  }
}

/** One question of cosign: the version of its protocol, then everything else as JSON. The answer is one line of JSON. */
export async function cosign([protocol, asked = ""]: string[]): Promise<number> {
  let said: object;
  try {
    if (protocol !== "v1") throw new Error("cosign starts this program by itself. Name a key hirz://<project>/<key>.");
    said = await answer(asked);
  } catch (error) {
    const problem = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
    said = { errorMessage: problem };
  }
  await Bun.write(Bun.stdout, JSON.stringify(said));
  return "errorMessage" in said ? 1 : 0;
}

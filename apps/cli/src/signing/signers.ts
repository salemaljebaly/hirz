import { type Answer, contract, type KeyHash, keyFacts } from "@hirz/contracts";
import type { Context } from "../command";
import { exits, Stop } from "../output";

const { keys } = contract;
export type Signer = Answer<typeof keys.signers>["items"][number];
type Place = Pick<Context, "call" | "project">;

export const signersOf = async ({ call, project }: Place) => (await call(keys.signers, { project })).items;
export async function signerNamed(context: Place, name: string): Promise<Signer> {
  const all = await signersOf(context);
  const found = all.find((one) => one.name === name || one.id === name);
  if (found) return found;
  const others = all.map((one) => one.name).join(", ");
  throw new Stop(
    `There is no key ${name} that you may sign with.`,
    "not_found",
    exits.notFound,
    others ? `There is ${others}.` : "Make one under Encryption keys, for signing.",
  );
}

/** Signs with exactly the version that the certificate or the public key of `signer` is for. */
export async function signWith(
  { call, project }: Place,
  { id, kind, version }: Pick<Signer, "id" | "kind" | "version">,
  what: { message: Buffer } | { digest: Buffer; hash: KeyHash },
  format: "der" | "raw" = "raw",
): Promise<Buffer> {
  const { signature } = await call(keys.sign, {
    ...{ project, key: id },
    body: {
      ...("message" in what
        ? { message: what.message.toString("base64") }
        : { digest: what.digest.toString("base64"), hash: what.hash }),
      ...{ version, ...(kind.startsWith("ecdsa") && { format }) },
    },
  });
  return Buffer.from(signature, "base64");
}
export const titleOf = ({ kind }: Pick<Signer, "kind">) => keyFacts(kind).title;

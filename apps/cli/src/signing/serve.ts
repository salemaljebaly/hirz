import { X509Certificate } from "node:crypto";
import { type KeyHash, keyHashes } from "@hirz/contracts";
import type { Context } from "../command";
import { put } from "../output";
import { type Signer, signersOf, signWith } from "./signers";

const der = (pem: string) =>
  (pem.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? []).map((one) =>
    new X509Certificate(one).raw.toString("hex"),
  );
/** Words of ours never hold a tab or a new line. What others wrote might. */
const line = (...cells: (string | number)[]) =>
  `${cells.map((cell) => String(cell).replace(/\p{Cc}/gu, " ")).join("\t")}\n`;

const about = (one: Signer) =>
  line(
    ...["key", one.id, one.name, one.kind, one.version],
    Buffer.from(one.publicKey, "base64").toString("hex"),
    [...(one.certificate ? der(one.certificate) : []), ...der(one.chain)].join(","),
  );

async function answer(context: Context, asked: string): Promise<string> {
  const [word, ...rest] = asked.split("\t");
  if (word === "keys") return `${(await signersOf(context)).map(about).join("")}${line("done")}`;
  if (word !== "sign") throw new Error(`This version of hirz does not know ${word}.`);
  const [id = "", kind, version, hash, hex = ""] = rest;
  const bytes = Buffer.from(hex, "hex");
  const what = keyHashes.includes(hash as KeyHash) ? { digest: bytes, hash: hash as KeyHash } : { message: bytes };
  const made = await signWith(context, { id, kind: kind as Signer["kind"], version: Number(version) }, what);
  return line("signature", made.toString("hex"));
}

/**
 * What our modules for other programs (PKCS #11, and the one for Windows)
 * talk to. They start this command and ask one line at a time, so everything
 * about signing in, proxies and certificates of the network is only here.
 *
 *     keys                                     → key … (one line each), done
 *     sign <id> <kind> <version> <hash|-> <hex> → signature <hex>
 *     anything that goes wrong                 → problem <code> <words>
 */
export async function serve(context: Context) {
  let left = "";
  const decoder = new TextDecoder();
  for await (const part of Bun.stdin.stream()) {
    left += decoder.decode(part, { stream: true });
    const lines = left.split("\n");
    left = lines.pop()!;
    for (const asked of lines) {
      const said = await answer(context, asked).catch((error: Error & { code?: string }) =>
        line("problem", error.code ?? "failed", error.message),
      );
      await put("stdout", said);
    }
  }
}

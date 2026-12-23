/**
 * Next.js makes up a name and a few keys for every build. In an image they
 * would differ each time, and nobody could check it by building it again. With
 * a commit in `SOURCE_COMMIT` they are made from that instead.
 *
 * The keys guard drafts and the variables of server actions. The dashboard has
 * neither, and in an image that everybody can load they are no secret anyway.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const commit = process.env.SOURCE_COMMIT;
if (commit) {
  const cache = join(import.meta.dir, "../apps/web/.next/cache");
  const made = (what: string, form: "hex" | "base64") =>
    new Bun.CryptoHasher("sha256").update(`${what} ${commit}`).digest(form);
  const later = Date.now() + 86_400_000;
  mkdirSync(cache, { recursive: true });
  const drafts = {
    previewModeId: made("id", "hex").slice(0, 32),
    previewModeSigningKey: made("sign", "hex"),
    previewModeEncryptionKey: made("encrypt", "hex"),
    expireAt: later,
  };
  writeFileSync(join(cache, ".previewinfo"), JSON.stringify(drafts));
  const actions = { "encryption.key": made("actions", "base64"), "encryption.expire_at": later };
  writeFileSync(join(cache, ".rscinfo"), JSON.stringify(actions));
}

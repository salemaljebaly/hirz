import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { utils } from "ssh2";
import { Authority } from "./authority";

export type Identity = { authority: Authority; sshKey: string };
/** What a proxy proves itself to agents with. It lives as long as the process. */
export const newIdentity = async (): Promise<Identity> => ({
  authority: await Authority.make(),
  sshKey: utils.generateKeyPairSync("ed25519").private,
});
/** The same, kept in a folder. Agents go on trusting the proxy after it was started again. */
export async function identityIn(folder: string): Promise<Identity> {
  const file = join(folder, "identity.json");
  const kept = await readFile(file, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (kept) {
    const { certificate, key, sshKey } = JSON.parse(kept);
    return { authority: await Authority.read({ certificate, key }), sshKey };
  }
  const { authority, sshKey } = await newIdentity();
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const { certificate, key } = authority;
  await writeFile(file, JSON.stringify({ certificate, key, sshKey }), { mode: 0o600, flag: "wx" });
  return { authority, sshKey };
}

import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { environment, setting } from "@hirz/config";
import { safeAt, storageAt } from "@hirz/providers";

/**
 * What a machine that runs Hirz does with its cloud: it keeps a copy of each
 * backup in a storage, and the root key in a place that outlives the machine.
 */
const [what, name] = process.argv.slice(2);
const usage = "Use: machine send [backup] | fetch [backup] | list | read-root-key | keep-root-key";
const folder = "/backups";
// The time is in the name, so the last one by name is the newest.
const backups = (names: string[]) => names.filter((file) => /^hirz-\d{8}-\d{6}\.dump$/.test(file)).sort();

function address(name: string) {
  const value = setting(name);
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}
const storage = () => storageAt(address("HIRZ_BACKUPS_TO"), environment());
const safe = () => safeAt(address("HIRZ_ROOT_KEY_AT"), environment());

const commands: Record<string, () => Promise<string>> = {
  async send() {
    const file = name ?? backups(readdirSync(folder)).at(-1);
    if (!file || !existsSync(`${folder}/${file}`)) throw new Error("There is no such backup.");
    const there = storage();
    await there.put(file, `${folder}/${file}`);
    const keep = Number(setting("HIRZ_KEEP_BACKUPS") || 0);
    const old = keep > 0 ? backups(await there.names()).slice(0, -keep) : [];
    for (const each of old) await there.remove(each);
    return `Copied ${file} to ${address("HIRZ_BACKUPS_TO")}.`;
  },
  async fetch() {
    const there = storage();
    const file = name ?? backups(await there.names()).at(-1);
    // Said on the way out of standard output, which is read by a program.
    if (!file) return "";
    if (existsSync(`${folder}/${file}`)) return file;
    const part = `${folder}/${file}.part`;
    try {
      await there.get(file, part);
      renameSync(part, `${folder}/${file}`);
    } finally {
      rmSync(part, { force: true });
    }
    return file;
  },
  list: async () => backups(await storage().names()).join("\n"),
  "read-root-key": async () => (await safe().read()) ?? "",
  async "keep-root-key"() {
    const key = (await Bun.stdin.text()).trim();
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Hand over the root key on standard input.");
    const place = safe();
    const there = await place.read();
    if (there && there !== key)
      throw new Error("Another root key is kept there already. It is left as it is, because an older backup needs it.");
    if (!there) await place.keep(key);
    return `The root key is kept at ${address("HIRZ_ROOT_KEY_AT")}.`;
  },
};

try {
  const run = commands[what ?? ""];
  if (!run) throw new Error(usage);
  const text = await run();
  if (text) console.log(text);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

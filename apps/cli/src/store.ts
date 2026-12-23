import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { environment } from "@hirz/config";
import { exits, Stop } from "./output";

const env = environment();
const home = () => env.HOME ?? homedir();
export const configFolder = () => join(env.XDG_CONFIG_HOME ?? join(home(), ".config"), "hirz");
export const cacheFolder = () => join(env.XDG_CACHE_HOME ?? join(home(), ".cache"), "hirz");

/** Written whole or not at all, and readable by this person only. */
export function writePrivate(path: string, content: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${process.pid}.new`;
  writeFileSync(next, content, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}
/** A folder that only this person can read, for as long as a program runs. */
export function folderForNow(name: string) {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
const read = <T>(path: string): T | undefined => {
  if (!existsSync(path)) return;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    throw new Stop(`${path} is not valid JSON.`, "bad_file", exits.failed);
  }
};

type Config = { server?: string; tokens?: Record<string, string> };
const configFile = () => join(configFolder(), "config.json");
export const readConfig = (): Config => read<Config>(configFile()) ?? {};

/**
 * The token goes to the keychain of the system. A machine without one, such as
 * a container, keeps it in a file that only this person can read.
 */
const keychain = { service: "hirz" };
const useKeychain = () => env.HIRZ_NO_KEYCHAIN !== "1";
export async function saveToken(server: string, token: string): Promise<"keychain" | "file"> {
  const config = readConfig();
  const { [server]: _, ...rest } = config.tokens ?? {};
  if (useKeychain()) {
    try {
      await Bun.secrets.set({ ...keychain, name: server, value: token });
      writePrivate(configFile(), JSON.stringify({ ...config, server, tokens: rest }, null, 2));
      return "keychain";
    } catch {}
  }
  writePrivate(configFile(), JSON.stringify({ ...config, server, tokens: { ...rest, [server]: token } }, null, 2));
  return "file";
}
export async function savedToken(server: string): Promise<string | undefined> {
  const inFile = readConfig().tokens?.[server];
  if (inFile || !useKeychain()) return inFile;
  return (await Bun.secrets.get({ ...keychain, name: server }).catch(() => null)) ?? undefined;
}
export async function forgetToken(server: string) {
  const config = readConfig();
  const { [server]: _, ...tokens } = config.tokens ?? {};
  writePrivate(configFile(), JSON.stringify({ ...config, tokens }, null, 2));
  if (useKeychain()) await Bun.secrets.delete({ ...keychain, name: server }).catch(() => {});
}

export type Link = {
  server?: string;
  project: string;
  environment: string;
  path?: string;
  /** Names of values that go into the app itself, where everybody can read them. */
  define?: string[];
};
export const linkName = ".hirz.json";
/** The link of this folder, or of the nearest folder above it. It holds no secret and is meant to be committed. */
export function findLink(from = process.cwd()): (Link & { folder: string }) | undefined {
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    const link = read<Link>(join(folder, linkName));
    if (link) return { ...link, folder };
    if (folder === dirname(folder)) return;
  }
}
export const forget = (path: string) => rmSync(path, { force: true });

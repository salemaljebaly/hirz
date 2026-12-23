import {
  closeSync,
  fchmodSync,
  fchownSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { usage } from "./output";

const idIn = (file: string, name: string | undefined) => {
  if (name === undefined || name === "") return;
  if (/^\d+$/.test(name)) return Number(name);
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((one) => one.startsWith(`${name}:`));
  if (!line) throw usage(`There is no ${file === "/etc/group" ? "group" : "user"} ${name} on this machine.`);
  return Number(line.split(":")[2]);
};
/** `app`, `app:web` or `1000:1000`. */
export function ownerOf(text: string) {
  const [user, group] = text.split(":");
  return { uid: idIn("/etc/passwd", user), gid: idIn("/etc/group", group) };
}
const seen = (path: string) => {
  try {
    return { content: readFileSync(path, "utf8"), ...statSync(path) };
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return;
    throw error;
  }
};
/** The file behind a link is replaced, and not the link. */
const behind = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export type Wanted = { mode: number; owner?: { uid: number | undefined; gid: number | undefined } | undefined };
/** Whether the file is already what it should be, its mode and owner included. */
export function isSame(path: string, content: string, { mode, owner }: Wanted) {
  const now = seen(path);
  return (
    !!now &&
    now.content === content &&
    (now.mode & 0o7777) === mode &&
    (owner?.uid === undefined || owner.uid === now.uid) &&
    (owner?.gid === undefined || owner.gid === now.gid)
  );
}
/**
 * Replaces a file whole. The new one is written next to it, where only this
 * program can read it, gets its owner and its mode, and takes its place in one
 * step. Whoever reads sees the old file or the new one, also when the power
 * goes in between.
 */
export function replaceFile(path: string, content: string | Buffer, { mode, owner }: Wanted) {
  const target = behind(path);
  const folder = dirname(target);
  mkdirSync(folder, { recursive: true });
  const next = join(folder, `.${basename(target)}.${crypto.randomUUID().slice(0, 8)}`);
  try {
    const file = openSync(next, "wx", 0o600);
    try {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      for (let at = 0; at < bytes.length; ) at += writeSync(file, bytes, at);
      const [now, own] = [seen(target), statSync(next)];
      const [uid, gid] = [owner?.uid ?? now?.uid ?? own.uid, owner?.gid ?? now?.gid ?? own.gid];
      if (uid !== own.uid || gid !== own.gid) fchownSync(file, uid, gid);
      fchmodSync(file, mode);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(next, target);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  // Windows keeps the names of a folder safe by itself, and refuses to be told.
  if (process.platform === "win32") return;
  const at = openSync(folder, "r");
  try {
    fsyncSync(at);
  } finally {
    closeSync(at);
  }
}

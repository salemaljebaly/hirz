import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const prefix = "hirz-files-";
const isFolder = (path: string | undefined): path is string => {
  if (!path) return false;
  try {
    accessSync(path, constants.W_OK);
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
/** Memory where the system has a folder in it, so nothing reaches the disk. */
const place = (env: Record<string, string | undefined>) =>
  [env.XDG_RUNTIME_DIR, process.platform === "linux" ? "/dev/shm" : undefined].find(isFolder) ?? tmpdir();
const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Somebody else's program runs as well.
    return (error as { code?: string }).code !== "ESRCH";
  }
};

/**
 * Secrets that are files, for as long as a program runs. Only this person can
 * read the folder. It goes when the program ends, and what a computer that was
 * switched off left behind goes the next time.
 */
export class HeldFiles {
  readonly folder: string;
  readonly remove = () => {
    process.off("exit", this.remove);
    rmSync(this.folder, { recursive: true, force: true });
  };
  constructor(env: Record<string, string | undefined>) {
    const inside = place(env);
    for (const name of readdirSync(inside)) {
      const pid = Number(name.match(new RegExp(`^${prefix}(\\d+)-`))?.[1]);
      const path = join(inside, name);
      try {
        if (pid && !isRunning(pid) && statSync(path).uid === process.getuid?.())
          rmSync(path, { recursive: true, force: true });
      } catch {}
    }
    // On a Mac the folder is behind a link, and its keychains are listed under where it really is.
    this.folder = realpathSync(mkdtempSync(join(inside, `${prefix}${process.pid}-`)));
    chmodSync(this.folder, 0o700);
    process.on("exit", this.remove);
  }
  /** Each in a folder of its own, so the name stays the one it had: some programs look at how it ends. */
  put(secret: string, name: string, content: string | Uint8Array) {
    const folder = join(this.folder, secret.replace(/[^\w.-]/g, "_"));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, name);
    writeFileSync(path, content, { mode: 0o600 });
    return path;
  }
}

/** A program gets the path of a file, and not what is in it. */
export const pathsOf = (
  { values, files }: { values: Record<string, string>; files: Record<string, string> },
  held: HeldFiles,
) =>
  Object.fromEntries(
    Object.entries(files).map(([secret, name]) => [
      secret,
      held.put(secret, name, Buffer.from(values[secret]!, "base64")),
    ]),
  );

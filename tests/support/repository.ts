import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch } from "./scratch";

/** A real git repository that no setting of this machine changes. */
export function repository() {
  const folder = scratch("hirz-repository");
  const env = {
    PATH: process.env.PATH!,
    HOME: folder,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_EMAIL: "someone@example.com",
    GIT_COMMITTER_EMAIL: "someone@example.com",
    GIT_COMMITTER_NAME: "Someone",
  };
  const run = (args: string[], more: Record<string, string> = {}) =>
    Bun.spawnSync(["git", "-C", folder, ...args], { env: { ...env, GIT_AUTHOR_NAME: "Someone", ...more } });
  const git = (...args: string[]) => {
    const it = run(args);
    if (!it.success) throw new Error(`git ${args.join(" ")}: ${it.stderr}`);
    return it.stdout.toString().trim();
  };
  /** Commits of one second have no order. Here each is a minute after the one before. */
  let at = Math.floor(Date.now() / 1000) - 86_400;
  git("init", "-q", "-b", "main");
  return {
    folder,
    env,
    git,
    write(path: string, text: string) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    },
    /** Commits everything and gives the hash of the commit. */
    commit(message: string, author = "Someone") {
      git("add", "-A");
      at += 60;
      const it = run(["commit", "-q", "-m", message], {
        GIT_AUTHOR_NAME: author,
        GIT_AUTHOR_DATE: `${at} +0200`,
        GIT_COMMITTER_DATE: `${at} +0200`,
      });
      if (!it.success) throw new Error(it.stderr.toString() + it.stdout.toString());
      return git("rev-parse", "HEAD");
    },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}
export type Repository = ReturnType<typeof repository>;

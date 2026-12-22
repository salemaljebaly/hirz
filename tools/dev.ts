/** Starts everything for development: `bun run dev`. The first run writes `.env` with fresh keys. */

import { existsSync } from "node:fs";
import { newKey } from "@hirz/crypto";

const root = `${import.meta.dir}/..`;
if (!existsSync(`${root}/.env`)) {
  await Bun.write(
    `${root}/.env`,
    [
      "DATABASE_URL=postgres://postgres:postgres@localhost:54329/hirz",
      `HIRZ_ROOT_KEY=${newKey().toString("hex")}`,
      `HIRZ_SESSION_SECRET=${newKey().toString("hex")}`,
      "HIRZ_URL=http://localhost:3000",
      "HIRZ_ALLOW_PRIVATE_TARGETS=true",
      "",
    ].join("\n"),
  );
  console.log("Wrote .env with fresh keys.");
}
const run = (cwd: string, ...cmd: string[]) =>
  Bun.spawn(cmd, { cwd: `${root}/${cwd}`, stdio: ["ignore", "inherit", "inherit"] });
const env = `--env-file=${root}/.env`;
const all = [
  run("apps/api", "bun", env, "--watch", "src/server.ts"),
  run("apps/api", "bun", env, "--watch", "src/worker.ts"),
  run("apps/web", "bun", "--bun", "next", "dev"),
];
process.once("SIGINT", () => all.map((child) => child.kill()));
await Promise.race(all.map((child) => child.exited));
for (const child of all) child.kill();

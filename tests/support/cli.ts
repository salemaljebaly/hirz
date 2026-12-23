import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { scratch } from "./scratch";
import type { Client, TestServer } from "./server";

export const commandFile = join(import.meta.dir, "../../apps/cli/src/main.ts");

/** The real program in its own folder and home, started the way a person starts it. */
export function commandLine(url: string, more: Record<string, string> = {}) {
  const folder = scratch("hirz-cli");
  const env: Record<string, string> = {
    PATH: process.env.PATH!,
    HOME: folder,
    HIRZ_URL: url,
    HIRZ_NO_KEYCHAIN: "1",
    ...more,
  };
  const start = (args: string[], own: Record<string, string> = {}, input = "") =>
    Bun.spawn([process.execPath, commandFile, ...args], {
      cwd: folder,
      env: { ...env, ...own },
      stdin: new TextEncoder().encode(input),
      stdout: "pipe",
      stderr: "pipe",
    });
  const run = async (args: string[], input = "", own: Record<string, string> = {}) => {
    const child = start(args, own, input);
    const [out, problems, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { out, problems, code };
  };
  /** Runs it, expects success, and reads the JSON answer. */
  const json = async (args: string[], input = "") => {
    const at = args.indexOf("--");
    const all = at < 0 ? [...args, "--json"] : [...args.slice(0, at), "--json", ...args.slice(at)];
    const answer = await run(all, input);
    if (answer.code !== 0) throw new Error(`${args.join(" ")} ended with ${answer.code}: ${answer.problems}`);
    return JSON.parse(answer.out);
  };
  return { folder, start, run, json, env };
}
export type CommandLine = ReturnType<typeof commandLine>;

/** A command line signed in as this person, in a folder linked to a new project. */
export async function signedIn(server: TestServer, person: Client, name = "Shop") {
  const project = await person.call(contract.projects.create, { body: { name } });
  const { token } = await person.call(contract.tokens.create, { body: { name: "Laptop", days: 30 } });
  const cli = commandLine(server.url);
  const answer = await cli.run(["login", "--token-stdin"], token);
  if (answer.code) throw new Error(answer.problems);
  await cli.json(["link", project.slug, "--environment", "dev"]);
  return Object.assign(cli, { project, token });
}
/** Waits until something is true, instead of sleeping for a guess. */
export async function until<T>(look: () => T | Promise<T>, seconds = 15): Promise<NonNullable<T>> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(50)) {
    const found = await look();
    if (found) return found as NonNullable<T>;
  }
  throw new Error("It did not happen in time.");
}

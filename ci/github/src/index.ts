import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { environment } from "@hirz/config";
import { client, contract, isOpen } from "@hirz/contracts";
import { formatOf, print } from "@hirz/formats";
import { hidden, isLoader, machineToken, missing } from "@hirz/machine";

const env = environment();
const input = (name: string) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
const say = (command: string, text: string) =>
  process.stdout.write(
    `::${command}::${text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}\n`,
  );

async function main() {
  const [url, machine, project, environment] = ["url", "machine", "project", "environment"].map((name) => {
    const value = input(name);
    if (!value) throw new Error(`Set ${name} for this step.`);
    return value;
  }) as [string, string, string, string];
  if (isOpen(url) && env.HIRZ_ALLOW_HTTP !== "1") throw new Error(`${url} is not encrypted. Use https.`);
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL && !env.HIRZ_ID_TOKEN)
    throw new Error("This job gets no token. Give it `permissions: { id-token: write, contents: read }`.");
  const server = url.replace(/\/$/, "");
  const audience = input("audience") || undefined;
  const token = machineToken({ way: "oidc", machine, audience }, server, env);
  const call = client({ url: server, token: () => token(), agent: "hirz-github" });
  const { items } = await call(
    contract.secrets.list,
    { project, query: { environment, path: input("path") || "/", reveal: true, resolve: true } },
    { signal: AbortSignal.timeout(30_000) },
  );
  const all: Record<string, string> = {};
  for (const { name, value } of items) if (value !== null) all[name] = value;
  // First hidden, then anything else, so that no later line of any step can show one.
  const { texts, shown } = hidden(all);
  for (const text of texts) for (const line of text.split(/\r?\n/)) if (line.length > 3) say("add-mask", line);

  const only = input("only")
    .split(/[\s,]+/)
    .filter(Boolean);
  const gone = missing([input("need"), ...only].join(","), all);
  if (gone.length) throw new Error(`Missing or empty in ${project}, ${environment}: ${gone.join(", ")}.`);
  const chosen = Object.fromEntries(Object.entries(all).filter(([name]) => !only.length || only.includes(name)));
  if (shown.length) say("notice", `Too short or too common to hide in the log: ${shown.join(", ")}.`);

  const as = input("as") || "env";
  if (as === "file") {
    const file = input("file");
    if (!file) throw new Error("Set file for this step.");
    const at = resolve(env.GITHUB_WORKSPACE ?? ".", file);
    mkdirSync(dirname(at), { recursive: true });
    const list = Object.entries(chosen).map(([name, value]) => ({ name, value }));
    writeFileSync(at, print(list, formatOf(file) ?? "env"), { mode: 0o600 });
    return;
  }
  const to = { env: env.GITHUB_ENV, outputs: env.GITHUB_OUTPUT }[as];
  if (!to) throw new Error("`as` is env, outputs or file.");
  let text = "";
  for (const [name, value] of Object.entries(chosen)) {
    if (as === "env" && isLoader(name)) {
      say("warning", `Left out ${name}: it changes how programs are loaded.`);
      continue;
    }
    // A mark that nobody can know, else a value could end itself early and set a variable of its own.
    const mark = `hirz_${crypto.randomUUID()}`;
    text += `${name}<<${mark}\n${value}\n${mark}\n`;
  }
  appendFileSync(to, text);
}

main().catch((error) => {
  say("error", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

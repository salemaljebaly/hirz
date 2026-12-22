import { readFileSync } from "node:fs";
import { contract, cover, type SecretWrite } from "@hirz/contracts";
import { type Format, formatOf, formats, parse, print } from "@hirz/formats";
import type { z } from "zod";
import { type Context, command, readInput } from "../command";
import { exits, Stop, usage } from "../output";

type Write = z.input<typeof SecretWrite>;
const say = (request: string | null, text: string) => (request ? "Sent for approval." : text);
const formatFrom = (name: string | undefined): Format => {
  if (!name) return "env";
  if (!formats.includes(name as Format)) throw usage(`The formats are: ${formats.join(", ")}`);
  return name as Format;
};

export const list = command({
  name: "list",
  about: "List secrets",
  options: { recursive: { type: "boolean", short: "r", about: "Folders inside as well" } },
  async run({ out, call, project, place }, _, { reveal = false, recursive = false }) {
    const answer = await call(contract.secrets.list, {
      project,
      query: { ...place, reveal, resolve: true, personal: true, recursive },
    });
    const { items } = (reveal ? answer : cover(contract.secrets.list.response, answer)) as typeof answer;
    out.print(items, () =>
      out.table(
        items.map((s) => [
          `${s.path === "/" ? "" : `${s.path}/`}${s.name}`,
          reveal ? (s.value ?? "") : `v${s.version}`,
          [s.personal && "yours", s.from && `from ${s.from}`, ...s.tags].filter(Boolean).join(", "),
        ]),
        ["NAME", reveal ? "VALUE" : "VERSION", ""],
      ),
    );
  },
});
export const get = command({
  name: "get",
  about: "Read one secret. In a pipe or with --reveal the value is printed",
  takes: "<name>",
  examples: ["hirz get DATABASE_URL --reveal", "hirz get API_KEY --reveal | pbcopy"],
  options: { version: { type: "string", about: "An older version" } },
  async run({ out, call, project, place }, [name], { reveal = false, version }) {
    if (!name) throw usage("Name a secret.");
    const secret = await call(contract.secrets.get, {
      project,
      name,
      query: { ...place, reveal, resolve: !version, personal: !version, ...(version && { version }) },
    });
    if (reveal && secret.value === null)
      throw new Stop(`You may see that ${name} exists, but not its value.`, "not_allowed", exits.notAllowed);
    out.print(reveal ? secret : cover(contract.secrets.get.response, secret), () =>
      reveal ? secret.value! : `${name} is set, version ${secret.version}. Add --reveal to print it.`,
    );
  },
});
export const set = command({
  name: "set",
  about: "Write secrets. Without a value it is read from standard input",
  takes: "<name>[=<value>] …",
  options: {
    message: { type: "string", short: "m", about: "Why" },
    personal: { type: "boolean", about: "Only for yourself" },
    comment: { type: "string", about: "A note, stored encrypted" },
  },
  examples: ["hirz set API_KEY < key.txt", "hirz set DEBUG=1 LOG_LEVEL=debug -m 'More logs'"],
  async run({ out, call, project, place, interactive }, names, { message = "", personal = false, comment }) {
    if (!names.length) throw usage("Name a secret.");
    const secrets: Write[] = [];
    for (const it of names) {
      const at = it.indexOf("=");
      if (at > 0) {
        secrets.push({ name: it.slice(0, at), value: it.slice(at + 1) });
        continue;
      }
      if (names.length > 1) throw usage("Only one value can come from standard input.");
      // A value typed on the command line stays in the history of the shell. This way does not.
      const value = interactive ? await askHidden(`Value of ${it}: `) : (await readInput()).replace(/\r?\n$/, "");
      secrets.push({ name: it, value });
    }
    if (comment) for (const secret of secrets) secret.comment = comment;
    const answer = await call(contract.secrets.write, { project, body: { ...place, message, personal, secrets } });
    out.print(answer, say(answer.request, `Saved ${secrets.map((s) => s.name).join(", ")} in ${place.environment}.`));
  },
});
async function askHidden(question: string): Promise<string> {
  process.stderr.write(question);
  process.stdin.setRawMode(true);
  let text = "";
  const decoder = new TextDecoder();
  try {
    for await (const chunk of process.stdin) {
      for (const char of decoder.decode(chunk, { stream: true })) {
        if (char === "\r" || char === "\n") return text;
        if (char === "\u0003") throw new Stop("Stopped.", "stopped", 130);
        text = char === "\u007f" ? text.slice(0, -1) : text + char;
      }
    }
    return text;
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write("\n");
  }
}
export const remove = command({
  name: "delete",
  about: "Delete secrets",
  takes: "<name> …",
  options: {
    message: { type: "string", short: "m", about: "Why" },
    personal: { type: "boolean", about: "Only your own value" },
  },
  async run({ out, call, project, place }, names, { message = "", personal = false }) {
    if (!names.length) throw usage("Name a secret.");
    const answer = await call(contract.secrets.delete, { project, body: { ...place, message, personal, names } });
    out.print(
      answer,
      say(answer.request, `Deleted ${names.join(", ")} from ${place.environment}. \`hirz rollback\` brings them back.`),
    );
  },
});
export const exported = command({
  name: "export",
  about: "Print every secret as a file",
  options: {
    format: { type: "string", short: "f", about: `One of ${formats.join(", ")}` },
    raw: { type: "boolean", about: "Leave references as they are written" },
  },
  examples: ["hirz export --format json --reveal > secrets.json"],
  async run({ out, call, project, place }, _, { format, raw = false, reveal = false }) {
    // The whole point of a file is its values, so it is asked for in words.
    if (!reveal)
      throw new Stop(
        "This prints every value.",
        "needs_reveal",
        exits.usage,
        "Add --reveal when that is what you want.",
      );
    const { items } = await call(contract.secrets.list, {
      project,
      query: { ...place, reveal: true, resolve: !raw, personal: !raw },
    });
    const text = print(
      items.map((s) => ({ name: s.name, value: s.value ?? "", ...(s.comment && { comment: s.comment }) })),
      formatFrom(format),
    );
    out.print(Object.fromEntries(items.map((s) => [s.name, s.value])), text);
  },
});
export const imported = command({
  name: "import",
  about: "Write the secrets of a file. Shows the differences first",
  takes: "<file | ->",
  options: {
    format: { type: "string", short: "f", about: `One of ${formats.join(", ")}` },
    yes: { type: "boolean", short: "y", about: "Do it. Without this you only see what would change" },
    message: { type: "string", short: "m", about: "Why" },
  },
  examples: ["hirz import .env", "hirz import .env --yes"],
  async run({ out, call, project, place }, [file], { format, yes, message }) {
    if (!file) throw usage("Name a file, or - for standard input.");
    const text = file === "-" ? await readInput() : readFileSync(file, "utf8");
    const items = parse(text, format ? formatFrom(format) : (formatOf(file) ?? "env"));
    if (!items.length) throw new Stop("There are no secrets in this file.", "empty_file", exits.failed);
    const now = new Map(
      (await call(contract.secrets.list, { project, query: { ...place, reveal: true } })).items.map((s) => [s.name, s]),
    );
    const changes = items
      .map((item) => ({ item, old: now.get(item.name) }))
      .filter(({ item, old }) => !old || old.value !== item.value)
      .map(({ item, old }) => ({ kind: old ? "update" : "create", item, version: old?.version ?? 0 }));
    const shown = changes.map(({ kind, item }) => ({ kind, name: item.name }));
    if (yes) {
      for (let i = 0; i < changes.length; i += 1000) {
        await call(contract.secrets.write, {
          project,
          body: {
            ...place,
            message: message ?? `Import ${file === "-" ? "from a pipe" : file.split(/[\\/]/).at(-1)}`,
            secrets: changes.slice(i, i + 1000).map(({ item, version }) => ({ ...item, version })),
          },
        });
      }
    }
    out.print({ applied: !!yes, unchanged: items.length - changes.length, changes: shown }, () =>
      [
        ...shown.map((c) => `${c.kind === "create" ? "+" : "~"} ${c.name}`),
        !changes.length
          ? "Everything is there already."
          : yes
            ? `Saved ${changes.length} in ${place.environment}.`
            : "Nothing changed yet. Add --yes to do it.",
      ].join("\n"),
    );
  },
});
/** The names as a type, so an editor completes them and a wrong one does not compile. */
export const types = command({
  name: "types",
  about: "Print TypeScript types for the names",
  examples: ["hirz types > hirz.d.ts"],
  async run(context: Context) {
    const { items } = await context.call(contract.secrets.list, {
      project: context.project,
      query: { ...context.place, resolve: true },
    });
    const names = [...new Set(items.map((s) => s.name))].sort();
    context.out.print(
      names,
      `// Made by \`hirz types\`. It holds names, never values.\nimport "@hirz/sdk";\ndeclare module "@hirz/sdk" {\n  interface Secrets {\n${names.map((n) => `    ${JSON.stringify(n)}: string;\n`).join("")}  }\n}\n`,
    );
  },
});

import type { Leftover, MigrationSource } from "@hirz/contracts";
import { FormatError, formatOf, type Item, literalNames, parse } from "@hirz/formats";
import { empty, type Found } from "../tree";

const usual: Record<string, string> = {
  development: "dev",
  develop: "dev",
  production: "prod",
  stage: "staging",
  testing: "test",
};
const titles: Record<string, string> = { dev: "Development", staging: "Staging", prod: "Production", test: "Test" };
const examples = /^(example|sample|template|dist|defaults?|schema)$/;

/** `.env.production.local`, `production.env` and `.env` say which environment they are for, and whose they are. */
export function readName(file: string): { environment?: string; own: boolean; example: boolean } | undefined {
  if (formatOf(file) !== "env") return undefined;
  const words = file
    .toLowerCase()
    .split(".")
    .filter((word) => word && word !== "env" && word !== "vars");
  const own = words.includes("local");
  const example = words.some((word) => examples.test(word));
  const [name] = words.filter((word) => word !== "local" && !examples.test(word));
  // Wrangler calls its file for development `.dev.vars`.
  return { ...(name && { environment: usual[name] ?? name }), own, example };
}

export function readFiles({ files, name, environment: standard }: MigrationSource<"files">): Found {
  const found = empty(name);
  const leftovers: Leftover[] = [];
  type Read = { file: string; environment: string; path: string; own: boolean; items: (Item & { literal: boolean })[] };
  const read: Read[] = [];
  for (const { path: file, content } of files) {
    const parts = file.split(/[\\/]/).filter((part) => part && part !== ".");
    const about = readName(parts.pop() ?? "");
    if (!about || about.example) {
      leftovers.push({ kind: "skipped-file", name: file });
      continue;
    }
    try {
      const quoted = literalNames(content);
      const items = parse(content, "env").map((item) => ({ ...item, literal: quoted.has(item.name) }));
      read.push({
        file,
        environment: about.environment ?? standard,
        path: `/${parts.join("/")}`,
        own: about.own,
        items,
      });
    } catch (error) {
      if (!(error instanceof FormatError)) throw error;
      // The message names the line and never the value.
      leftovers.push({ kind: "unreadable-file", name: file, ...(error.line && { where: String(error.line) }) });
    }
  }
  // Files of one person come last and win, as they do in the frameworks that read them.
  read.sort((a, b) => Number(a.own) - Number(b.own) || (a.file < b.file ? -1 : 1));
  const spots = new Map<string, { file: string; secret: Found["secrets"][number] }>();
  const slugs = new Set<string>();
  for (const { file, environment, path, items } of read) {
    slugs.add(environment);
    const hidden = new Map<string, number>();
    for (const item of items) {
      const key = `${environment}:${path}\n${item.name}`;
      const before = spots.get(key);
      if (before && before.secret.value !== item.value) hidden.set(before.file, (hidden.get(before.file) ?? 0) + 1);
      spots.set(key, { file, secret: { environment, path, ...item } });
    }
    for (const [name, count] of hidden) leftovers.push({ kind: "overridden", name, where: file, count });
  }
  found.secrets = [...spots.values()].map(({ secret }) => secret);
  found.environments = [...slugs].sort().map((slug) => ({ slug, name: titles[slug] ?? slug }));
  found.leftovers = leftovers;
  // A name in braces is taken for a reference only when the same folder has it.
  found.reference = (text, from) =>
    spots.has(`${from.environment}:${from.path}\n${text}`) ? { ...from, name: text } : undefined;
  return found;
}

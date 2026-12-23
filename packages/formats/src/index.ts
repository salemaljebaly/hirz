import { parse as parseYaml, stringify as printYaml } from "yaml";

export * from "./template";
/** Files that hold secrets, read and written the same way in the dashboard, the command line and the SDK. */
export type Item = { name: string; value: string; comment?: string };
export const formats = ["env", "json", "yaml", "csv"] as const;
export type Format = (typeof formats)[number];
export class FormatError extends Error {
  override name = "FormatError";
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(line ? `Line ${line}: ${message}` : message);
  }
}

export function formatOf(fileName: string): Format | undefined {
  const end = fileName.toLowerCase().split(/[\\/]/).at(-1) ?? "";
  if (/^\.?env\b|\.env$|^\.dev\.vars$/.test(end)) return "env";
  return ({ json: "json", yaml: "yaml", yml: "yaml", csv: "csv" } as const)[end.split(".").at(-1) as "json"];
}

/** Folders that hold what tools have made or fetched. */
export const skippedFolders = /^(node_modules|vendor|dist|build|target|\.git|\.next|\.venv)$/;

export function parse(text: string, format: Format): Item[] {
  const clean = text.replace(/^\uFEFF/, "");
  const items = { env: parseEnv, json: fromJson, yaml: fromYaml, csv: parseCsv }[format](clean);
  const seen = new Map<string, Item>();
  for (const item of items) {
    if (!/^[^\s/=:]{1,512}$/.test(item.name))
      throw new FormatError(`"${item.name.slice(0, 40)}" cannot be the name of a secret.`);
    seen.set(item.name, item);
  }
  return [...seen.values()];
}

export function print(items: Item[], format: Format): string {
  if (format === "json") return `${JSON.stringify(asObject(items), null, 2)}\n`;
  if (format === "yaml")
    return items.length
      ? printYaml(asObject(items), {
          lineWidth: 0,
          defaultStringType: "QUOTE_DOUBLE",
          defaultKeyType: "PLAIN",
        })
      : "";
  if (format === "csv")
    return [["name", "value", "comment"], ...items.map((i) => [i.name, i.value, i.comment ?? ""])]
      .map((cells) => `${cells.map(cell).join(",")}\r\n`)
      .join("");
  return items
    .map(
      ({ name, value, comment }) =>
        `${
          comment
            ? comment
                .split(/\r\n?|\n/)
                .map((line) => `# ${line}\n`)
                .join("")
            : ""
        }${name}=${quote(value)}\n`,
    )
    .join("");
}
const asObject = (items: Item[]) => Object.fromEntries(items.map((i) => [i.name, i.value]));

/** Plain when nothing can go wrong, single quotes when they are enough, else double quotes with escapes. */
function quote(value: string) {
  if (/^[\w./:@%+,-]*$/.test(value)) return value;
  if (!/['\r\n]/.test(value)) return `'${value}'`;
  return `"${value
    .replace(/[\\"$`]/g, "\\$&")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

/** Where an entry stands in the text, without its comments. */
type Entry = Item & { from: number; to: number; literal: boolean };
function envEntries(text: string): Entry[] {
  const items: Entry[] = [];
  let comments: string[] = [];
  let at = 0;
  let line = 1;
  const rest = () => text.slice(at);
  const skip = (length: number) => {
    line += text.slice(at, at + length).split("\n").length - 1;
    at += length;
  };
  while (at < text.length) {
    const blank = rest().match(/^[^\S\n]*(\n|$)/);
    if (blank) {
      comments = [];
      skip(Math.max(1, blank[0].length));
      continue;
    }
    const comment = rest().match(/^[^\S\n]*#[^\S\n]?(.*)(\n|$)/);
    if (comment) {
      comments.push(comment[1]!.trimEnd());
      skip(comment[0].length);
      continue;
    }
    const from = at;
    const start = rest().match(/^[^\S\n]*(?:export[^\S\n]+)?([^\s=:#]+)[^\S\n]*(?:=|:[^\S\n])[^\S\n]*/);
    if (!start) throw new FormatError("this is not NAME=value.", line);
    skip(start[0].length);
    let value: string;
    const mark = text[at];
    if (mark === '"' || mark === "'" || mark === "`") {
      const found = rest().match(
        mark === '"' ? /^"((?:[^"\\]|\\[\s\S])*)"/ : mark === "'" ? /^'([^']*)'/ : /^`([^`]*)`/,
      );
      if (!found) throw new FormatError("a quote is not closed.", line);
      value = mark === '"' ? plain(found[1]!) : found[1]!;
      skip(found[0].length);
      const tail = rest().match(/^[^\S\n]*(#.*)?(\n|$)/);
      if (!tail) throw new FormatError("there is text after the closing quote.", line);
      skip(tail[0].length);
    } else {
      const found = rest().match(/^(.*?)(?:[^\S\n]+#.*)?(\r?\n|$)/)!;
      value = found[1]!.trim();
      if (value.startsWith("#")) value = "";
      skip(found[0].length);
    }
    items.push({
      name: start[1]!,
      value,
      ...(comments.length && { comment: comments.join("\n") }),
      literal: mark === "'",
      from,
      to: at,
    });
    comments = [];
  }
  return items;
}
const parseEnv = (text: string): Item[] => envEntries(text).map(({ from: _, to: __, literal: ___, ...item }) => item);
/** The names whose value stands in single quotes, where a `$` means nothing special to any tool. */
export const literalNames = (text: string) =>
  new Set(envEntries(text).flatMap(({ name, literal }) => (literal ? [name] : [])));

/** Changes some names of an .env file. Everything else stays as it is, comments and order too. */
export function editEnv(text: string, changes: ReadonlyMap<string, string | undefined>): string {
  const left = new Map(changes);
  let result = "";
  let at = 0;
  for (const { name, from, to } of envEntries(text)) {
    if (!changes.has(name)) continue;
    const value = changes.get(name);
    // A name that is there twice is written once.
    result += text.slice(at, from) + (left.delete(name) && value !== undefined ? line(name, value) : "");
    at = to;
  }
  result += text.slice(at);
  for (const [name, value] of left)
    if (value !== undefined) result += `${result && !result.endsWith("\n") ? "\n" : ""}${line(name, value)}`;
  return result;
}
/** Quotes that a shell and the PHP reader of these files both understand. */
const line = (name: string, value: string) =>
  `${name}=${
    /['\r\n]/.test(value)
      ? `"${value
          .replace(/[\\"$]/g, "\\$&")
          .replaceAll("\n", "\\n")
          .replaceAll("\r", "\\r")}"`
      : quote(value)
  }\n`;
const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
const plain = (text: string) =>
  text.replace(/\\([\s\S])/g, (whole, char: string) => escapes[char] ?? (/[\\"$`]/.test(char) ? char : whole));

function fromObject(value: unknown): Item[] {
  if (value === null || value === undefined) return [];
  if (typeof value !== "object" || Array.isArray(value))
    throw new FormatError("The file has to be an object of names and values.");
  return Object.entries(value).map(([name, v]) => ({
    name,
    value:
      typeof v === "string"
        ? v
        : v === null || v === undefined
          ? ""
          : typeof v === "object"
            ? JSON.stringify(v)
            : String(v),
  }));
}
function fromJson(text: string) {
  try {
    return fromObject(JSON.parse(text || "{}"));
  } catch (error) {
    throw error instanceof FormatError ? error : new FormatError("This is not valid JSON.");
  }
}
function fromYaml(text: string) {
  try {
    // "failsafe" keeps every plain value as the text it is: 007 stays 007 and no stays no.
    return fromObject(parseYaml(text, { schema: "failsafe", maxAliasCount: 20 }));
  } catch (error) {
    throw error instanceof FormatError ? error : new FormatError("This is not valid YAML.");
  }
}

const cell = (text: string) => (/[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
function parseCsv(text: string): Item[] {
  const rows: string[][] = [];
  let row: string[] = [];
  const cells = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  while (cells.lastIndex < text.length) {
    const found = cells.exec(text);
    if (!found) throw new FormatError("a quote is not closed.", rows.length + 1);
    row.push(found[1] !== undefined ? found[1].replaceAll('""', '"') : found[2]!);
    if (found[3] !== ",") {
      rows.push(row);
      row = [];
    } else if (cells.lastIndex >= text.length) row.push("");
  }
  if (row.length) rows.push(row);
  const [first, ...others] = rows.filter((r) => r.some(Boolean));
  if (!first) return [];
  const titles = first.map((title) => title.trim().toLowerCase());
  const column = (...names: string[]) => titles.findIndex((title) => names.includes(title));
  const [name, value, comment] = [column("name", "key"), column("value"), column("comment", "note")];
  if (name < 0 || value < 0) throw new FormatError("The first line needs the columns name and value.");
  return others.map((r) => ({
    name: r[name] ?? "",
    value: r[value] ?? "",
    ...(comment >= 0 && r[comment] && { comment: r[comment] }),
  }));
}

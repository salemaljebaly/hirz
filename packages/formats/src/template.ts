import { FormatError } from "./index";

/**
 * Files made from secrets. `{{ NAME }}` is a value, `{{ NAME ? "text" }}` has
 * something for when it is not there, and `| json` and the others fit it into
 * the file around it. `{{ each }}` … `{{ end }}` is repeated for every secret,
 * with `{{ name }}` and `{{ value }}` in it. `\{{` is just two braces.
 */
const filters: Record<string, (value: string) => string> = {
  json: (value) => JSON.stringify(value),
  base64: (value) => Buffer.from(value).toString("base64"),
  url: encodeURIComponent,
  shell: (value) => `'${value.replaceAll("'", "'\\''")}'`,
  trim: (value) => value.trim(),
  lines: (value) => value.replaceAll("\\n", "\n"),
};
type Part =
  { text: string } | { name: string; other?: string; filters: string[]; line: number } | { each: Part[]; line: number };

const tag = /\\\{\{|\{\{(-?)\s*(.*?)\s*(-?)\}\}/gs;
const inside = /^([^\s|?{}"]+)(?:\s*\?\s*("(?:[^"\\]|\\.)*"))?((?:\s*\|\s*\w+)*)$/;

export type Template = (values: Readonly<Record<string, string>>) => string;
/** Reads a template once. What is wrong in it is said now, with its line, and not when a file is due. */
export function template(source: string): Template & { names: string[] } {
  const root: Part[] = [];
  const open: { parts: Part[]; line: number }[] = [{ parts: root, line: 0 }];
  const names = new Set<string>();
  let at = 0;
  let line = 1;
  let trimNext = false;
  const add = (text: string, trimEnd: boolean) => {
    let piece = trimNext ? text.replace(/^[^\S\n]*\n?/, "") : text;
    if (trimEnd) piece = piece.replace(/\n?[^\S\n]*$/, "");
    if (piece) open.at(-1)!.parts.push({ text: piece });
  };
  for (const found of source.matchAll(tag)) {
    line += source.slice(at, found.index).split("\n").length - 1;
    const [whole, left, content = "", right] = found;
    add(source.slice(at, found.index), left === "-");
    trimNext = right === "-";
    at = found.index + whole.length;
    // A tag may have line breaks inside it. They count for the next one.
    const here = line;
    line += whole.split("\n").length - 1;
    if (whole === "\\{{") {
      open.at(-1)!.parts.push({ text: "{{" });
      continue;
    }
    if (content === "each") {
      if (open.length > 1) throw new FormatError("each cannot stand inside another each.", here);
      const each: Part[] = [];
      open.at(-1)!.parts.push({ each, line: here });
      open.push({ parts: each, line: here });
      continue;
    }
    if (content === "end") {
      if (open.length === 1) throw new FormatError("there is no each before this end.", here);
      open.pop();
      continue;
    }
    const parts = inside.exec(content);
    if (!parts) throw new FormatError(`{{ ${content} }} is not a name.`, here);
    const used = parts[3]!
      .split("|")
      .map((name) => name.trim())
      .filter(Boolean);
    const wrong = used.find((name) => !filters[name]);
    if (wrong)
      throw new FormatError(`there is no filter ${wrong}. There are ${Object.keys(filters).join(", ")}.`, here);
    const other = parts[2] === undefined ? {} : { other: JSON.parse(parts[2]) as string };
    if (open.length === 1) names.add(parts[1]!);
    open.at(-1)!.parts.push({ name: parts[1]!, ...other, filters: used, line: here });
  }
  add(source.slice(at), false);
  if (open.length > 1) throw new FormatError("this each has no end.", open.at(-1)!.line);

  const print = (parts: Part[], values: Readonly<Record<string, string>>): string =>
    parts
      .map((part) => {
        if ("text" in part) return part.text;
        if ("each" in part)
          return Object.keys(values)
            .sort()
            .map((name) => print(part.each, { ...values, name, value: values[name]! }))
            .join("");
        const value = Object.hasOwn(values, part.name) ? values[part.name] : part.other;
        if (value === undefined) throw new FormatError(`there is no secret ${part.name}.`, part.line);
        return part.filters.reduce((text, name) => filters[name]!(text), value);
      })
      .join("");
  return Object.assign((values: Readonly<Record<string, string>>) => print(root, values), { names: [...names] });
}

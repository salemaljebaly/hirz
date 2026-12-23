import "server-only";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { contract } from "@hirz/contracts";
import { marked, type Token, type Tokens } from "marked";
import { cache } from "react";
import { anchorOf, hrefOf, inOrder, repository } from "./pages";

const folder = join(process.cwd(), "../../docs");

/** Every page there is, from its address to its file. An address from outside is only looked up here. */
const files = cache(() => {
  const all = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".md"));
  return new Map(all.map((file) => [file.replace(/(^|\/)README\.md$/, "").replace(/\.md$/, ""), file]));
});

export type Doc = { slug: string; file: string; title: string; source: string; tokens: Token[] };
export const readDoc = cache((slug: string): Doc | undefined => {
  const file = files().get(slug);
  if (file === undefined) return;
  const source = readFileSync(join(folder, file), "utf8");
  const tokens = marked.lexer(source);
  const title = tokens.find((one): one is Tokens.Heading => one.type === "heading")?.text ?? slug;
  return { slug, file, title, source, tokens };
});
export const everyDoc = () => {
  const rest = [...files().keys()].filter((slug) => !inOrder.includes(slug)).sort();
  return [...inOrder, ...rest].map((slug) => readDoc(slug)).filter((doc) => doc !== undefined);
};

/** Where a link of a page leads: to another page here, or to the file in the repository. */
export function follow(doc: Pick<Doc, "file">, href: string) {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [path = "", anchor] = href.split("#");
  const target = posix.join("docs", posix.dirname(doc.file), path);
  const slug = [...files()].find(([, file]) => `docs/${file}` === target)?.[0];
  return (slug === undefined ? `${repository}/blob/main/${target}` : hrefOf(slug)) + (anchor ? `#${anchor}` : "");
}

const plain = (tokens: Token[]): string =>
  tokens
    .map((one) => {
      if (one.type === "table") {
        const { header, rows } = one as Tokens.Table;
        return [header, ...rows].flatMap((row) => row.map((cell) => plain(cell.tokens))).join(" ");
      }
      if (one.type === "list") return (one as Tokens.List).items.map((item) => plain(item.tokens)).join(" ");
      return "tokens" in one && one.tokens ? plain(one.tokens) : "text" in one ? String(one.text) : "";
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

export type Found = { href: string; page: string; title: string; text: string };
/** One entry for each heading, with the words below it. */
export const searchIndex = cache((): Found[] => [
  ...everyDoc().flatMap((doc) => {
    const parts: Found[] = [];
    for (const token of doc.tokens) {
      if (token.type === "heading") {
        const { text, depth } = token as Tokens.Heading;
        const href = hrefOf(doc.slug) + (depth === 1 ? "" : `#${anchorOf(text)}`);
        parts.push({ href, page: doc.title, title: text.replaceAll("`", ""), text: "" });
      } else if (parts.length) parts.at(-1)!.text += ` ${plain([token])}`;
    }
    return parts;
  }),
  ...Object.entries(contract).flatMap(([area, routes]) =>
    Object.entries(routes).map(([name, route]) => ({
      href: `/docs/api/${area}#${name}`,
      page: "API",
      title: `${area}.${name}`,
      text: `${route.summary} ${route.method} ${route.path}`,
    })),
  ),
]);

/** What a program that reads text gets for an address. */
export const textOf = (slug: string) => (existsSync(folder) ? readDoc(slug)?.source : undefined);

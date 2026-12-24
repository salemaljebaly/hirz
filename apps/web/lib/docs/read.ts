import "server-only";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { contract } from "@hirz/contracts";
import { marked, type Token, type Tokens } from "marked";
import { cache } from "react";
import type { Locale } from "@/i18n/locales";
import { anchorOf, hrefOf, inOrder, repository } from "./pages";

const folder = join(process.cwd(), "../../docs");
/** Where a translation lies, under the same name as the English page. */
const arabic = "ar/";

/** Every page there is, from its address to its file. An address from outside is only looked up here. */
const files = cache(() => {
  const all = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".md") && !file.startsWith(arabic),
  );
  return new Map(all.map((file) => [file.replace(/(^|\/)README\.md$/, "").replace(/\.md$/, ""), file]));
});

/** A heading keeps the anchor of the English page in every language, so a link to it works in both. */
export type Heading = Tokens.Heading & { anchor: string };
const isHeading = (token: Token): token is Heading => token.type === "heading";
/** All headings of a page, also those inside tabs. Only the outermost tokens can be one. */
const headingsOf = (tokens: Token[]) => tokens.filter(isHeading);

export type Doc = { slug: string; file: string; language: Locale; title: string; source: string; tokens: Token[] };
const load = (slug: string, file: string, language: Locale): Doc => {
  const source = readFileSync(join(folder, file), "utf8");
  const tokens = marked.lexer(source);
  return { slug, file, language, title: headingsOf(tokens)[0]?.text ?? slug, source, tokens };
};
/** The page in this language, or in English when it is not translated. `language` says which one it is. */
export const readDoc = cache((slug: string, language: Locale = "en"): Doc | undefined => {
  const file = files().get(slug);
  if (file === undefined) return;
  const english = load(slug, file, "en");
  const anchors = headingsOf(english.tokens).map((one) => {
    one.anchor = anchorOf(one.text);
    return one.anchor;
  });
  if (language === "en" || !existsSync(join(folder, arabic, file))) return english;
  const translated = load(slug, arabic + file, language);
  headingsOf(translated.tokens).forEach((one, i) => {
    one.anchor = anchors[i] ?? anchorOf(one.text);
  });
  return translated;
});
export const everyDoc = (language: Locale = "en") => {
  const rest = [...files().keys()].filter((slug) => !inOrder.includes(slug)).sort();
  return [...inOrder, ...rest].map((slug) => readDoc(slug, language)).filter((doc) => doc !== undefined);
};

/** Where a link of a page leads: to another page here, or to the file in the repository. */
export function follow(doc: Pick<Doc, "file">, href: string) {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [path = "", anchor] = href.split("#");
  const target = posix.join("docs", posix.dirname(doc.file), path);
  const page = target.replace(/^docs\/(ar\/)?/, "");
  const slug = target.startsWith("docs/") && [...files()].find(([, file]) => file === page)?.[0];
  return (typeof slug === "string" ? hrefOf(slug) : `${repository}/blob/main/${target}`) + (anchor ? `#${anchor}` : "");
}

const plain = (tokens: Token[]): string =>
  tokens
    .map((one) => {
      if (one.type === "html") return "";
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

/** The first sentence of a page. It says what the page is about. */
export const aboutOf = ({ tokens }: Doc) => {
  const first = tokens.find((one): one is Tokens.Paragraph => one.type === "paragraph")?.text ?? "";
  const words = first.replace(/\[(.+?)\]\(.+?\)/g, "$1").replace(/\*\*|`/g, "");
  return words.split(/(?<=[.؟?])\s/)[0]!;
};

export type Found = { href: string; page: string; title: string; text: string };
/** One entry for each heading, with the words below it. A translated page is found by its English title too. */
export const searchIndex = (language: Locale): Found[] => [
  ...everyDoc(language).flatMap((doc) => {
    const parts: Found[] = [];
    for (const token of doc.tokens) {
      if (isHeading(token)) {
        const { text, depth, anchor } = token;
        const href = hrefOf(doc.slug) + (depth === 1 ? "" : `#${anchor}`);
        const also = depth === 1 && doc.language !== "en" ? readDoc(doc.slug)!.title : "";
        parts.push({ href, page: doc.title, title: text.replaceAll("`", ""), text: also });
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
];

/** What a program that reads text gets for an address: `agents`, or `ar/agents` for the translation. */
export function textOf(address: string) {
  if (!existsSync(folder)) return;
  const slug = address.replace(/^(ar\/)?/, "").replace(/^index$|(^|\/)README$/, "");
  return readDoc(slug, address.startsWith(arabic) ? "ar" : "en")?.source;
}
/** The address of the text of a page. */
export const textHref = ({ slug, language }: Pick<Doc, "slug" | "language">) =>
  `/docs/${language === "ar" ? arabic : ""}${slug || "index"}.md`;

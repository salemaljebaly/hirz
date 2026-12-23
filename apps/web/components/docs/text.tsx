import type { Token, Tokens } from "marked";
import Link from "next/link";
import { createElement, Fragment, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { anchorOf } from "@/lib/docs/pages";
import { Sample } from "./sample";

type Follow = (href: string) => string;
/** Elements in an order that never changes, so they need no keys. */
const inARow = (all: ReactNode[]) => createElement(Fragment, null, ...all);

export const A = ({ href, children }: { href: string; children: ReactNode }) => {
  const look = "font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink";
  return href.startsWith("/") ? (
    <Link href={href as "/"} className={look}>
      {children}
    </Link>
  ) : (
    <a href={href} className={look}>
      {children}
    </a>
  );
};
export const Mono = ({ children }: { children: ReactNode }) => (
  <code className="rounded bg-sunken px-1 py-0.5 font-mono text-[0.9em] break-words">{children}</code>
);
export const headings = {
  1: "text-2xl font-semibold tracking-tight sm:text-3xl",
  2: "mt-6 scroll-mt-20 border-t border-line pt-6 text-lg font-semibold tracking-tight",
  3: "mt-2 scroll-mt-20 font-semibold",
};
export function Heading({ depth, anchor, children }: { depth: number; anchor?: string; children: ReactNode }) {
  const Tag = `h${depth}` as "h2";
  return (
    <Tag id={anchor} className={headings[Math.min(depth, 3) as 1]}>
      {anchor ? (
        <a href={`#${anchor}`} className="decoration-line-strong underline-offset-4 hover:underline">
          {children}
        </a>
      ) : (
        children
      )}
    </Tag>
  );
}
export const Grid = ({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) => (
  // A wide table scrolls in its own box, and a keyboard has to reach that box.
  // biome-ignore lint/a11y/noNoninteractiveTabindex: see above
  <section tabIndex={0} aria-label="Table" className="overflow-x-auto rounded-xl border border-line">
    <table className="w-full text-start text-[13px]">
      <thead className="bg-sunken text-muted">
        {createElement(
          "tr",
          null,
          ...head.map((cell) => createElement("th", { className: "px-3 py-2 text-start font-medium" }, cell)),
        )}
      </thead>
      <tbody>
        {inARow(
          rows.map((row) =>
            createElement(
              "tr",
              { className: "border-t border-line align-top" },
              ...row.map((cell) => createElement("td", { className: "min-w-28 px-3 py-2" }, cell)),
            ),
          ),
        )}
      </tbody>
    </table>
  </section>
);

const inline = (tokens: Token[] | undefined, follow: Follow): ReactNode =>
  inARow((tokens ?? []).map((token) => piece(token, follow)));

function piece(token: Token, follow: Follow): ReactNode {
  switch (token.type) {
    case "strong":
      return <strong className="font-semibold">{inline(token.tokens, follow)}</strong>;
    case "em":
      return <em>{inline(token.tokens, follow)}</em>;
    case "codespan":
      return <Mono>{token.text}</Mono>;
    case "link":
      return <A href={follow(token.href)}>{inline(token.tokens, follow)}</A>;
    case "br":
      return <br />;
    default:
      return "tokens" in token && token.tokens ? inline(token.tokens, follow) : (token as Tokens.Text).text;
  }
}

function block(token: Token, follow: Follow): ReactNode {
  switch (token.type) {
    case "heading": {
      const { depth, text, tokens } = token as Tokens.Heading;
      return (
        <Heading depth={depth} {...(depth > 1 && { anchor: anchorOf(text) })}>
          {inline(tokens, follow)}
        </Heading>
      );
    }
    case "code":
      return <Sample text={token.text} language={token.lang ?? ""} />;
    case "list": {
      const { ordered, items } = token as Tokens.List;
      const Tag = ordered ? "ol" : "ul";
      return (
        <Tag className={cn("grid gap-2 ps-5 marker:text-faint", ordered ? "list-decimal" : "list-disc")}>
          {inARow(
            items.map(({ tokens }) =>
              createElement("li", { className: "space-y-3 ps-1" }, <Text tokens={tokens} follow={follow} />),
            ),
          )}
        </Tag>
      );
    }
    case "table": {
      const { header, rows } = token as Tokens.Table;
      const cells = (row: Tokens.TableCell[]) => row.map((cell) => inline(cell.tokens, follow));
      return <Grid head={cells(header)} rows={rows.map(cells)} />;
    }
    case "paragraph":
      return <p>{inline(token.tokens, follow)}</p>;
    case "space":
    case "html":
      return null;
    default:
      return piece(token, follow);
  }
}
/** A page of Markdown as elements. Nothing of it reaches the browser as HTML text. */
export const Text = ({ tokens, follow }: { tokens: Token[]; follow: Follow }) =>
  inARow(tokens.map((token) => block(token, follow)));

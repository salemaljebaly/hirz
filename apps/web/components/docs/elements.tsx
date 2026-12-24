import Link from "next/link";
import { createElement, Fragment, type ReactNode } from "react";

/** Elements in an order that never changes, so they need no keys. */
export const inARow = (all: ReactNode[]) => createElement(Fragment, null, ...all);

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
  <code dir="ltr" className="rounded bg-sunken px-1 py-0.5 font-mono text-[0.9em] break-words">
    {children}
  </code>
);
export const headings = {
  1: "text-3xl font-semibold ltr:tracking-tight sm:text-4xl",
  2: "mt-8 scroll-mt-20 text-xl font-semibold ltr:tracking-tight",
  3: "mt-4 scroll-mt-20 text-base font-semibold",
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

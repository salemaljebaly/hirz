import { TriangleAlert } from "lucide-react";
import type { Token, Tokens } from "marked";
import { createElement, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Heading as HeadingToken } from "@/lib/docs/read";
import { A, Grid, Heading, inARow, Mono } from "./elements";
import { Sample } from "./sample";
import { Setup } from "./setup";
import { type Tab, Tabbed } from "./tabbed";
import { AgentStory } from "./try/agent";
import { DeployChooser } from "./try/deploy";
import { WhoReads } from "./try/readers";
import { References } from "./try/references";

type Follow = (href: string) => string;

const inline = (tokens: Token[] | undefined, follow: Follow): ReactNode =>
  inARow((tokens ?? []).map((token) => piece(token, follow)));

function piece(token: Token, follow: Follow): ReactNode {
  switch (token.type) {
    case "strong":
      return <strong className="font-semibold">{inline(token.tokens, follow)}</strong>;
    case "em":
      return <em>{inline(token.tokens, follow)}</em>;
    case "html":
      return null;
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
      const { depth, anchor, tokens } = token as HeadingToken;
      return (
        <Heading depth={depth} {...(depth > 1 && { anchor })}>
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
        <Tag
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] gap-2 ps-5 marker:text-faint",
            ordered ? "list-decimal" : "list-disc",
          )}
        >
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
    case "blockquote":
      return (
        <div className="flex gap-3 rounded-xl bg-warn-soft px-4 py-3">
          <TriangleAlert className="mt-1 size-4 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0 space-y-3">
            <Text tokens={token.tokens ?? []} follow={follow} />
          </div>
        </div>
      );
    case "paragraph":
      return <p>{inline(token.tokens, follow)}</p>;
    case "space":
      return null;
    case "html":
      return tries[markOf(token)?.replace("try: ", "") ?? ""] ?? null;
    default:
      return piece(token, follow);
  }
}
/** `<!-- cards -->` and its kind: words in a page that only this reader understands. Elsewhere nobody sees them. */
const markOf = (token: Token | undefined) =>
  token?.type === "html" ? token.raw.match(/^<!-- (.+?) -->\s*$/)?.[1] : undefined;
const tries: Record<string, ReactNode> = {
  deploy: <DeployChooser />,
  agent: <AgentStory />,
  readers: <WhoReads />,
  references: <References />,
  mine: <Setup open />,
};

/** A table with what somebody wants to do and the page about it, as cards. */
function Cards({ rows, follow }: { rows: Tokens.TableCell[][]; follow: Follow }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {inARow(
        rows.map(([wish, read]) =>
          createElement(
            "li",
            {
              className:
                "grid content-start gap-1 rounded-xl border border-line bg-surface p-4 transition-colors hover:border-line-strong",
            },
            <span className="text-[13px] text-muted">{inline(wish!.tokens, follow)}</span>,
            <span>{inline(read!.tokens, follow)}</span>,
          ),
        ),
      )}
    </ul>
  );
}
/** Each heading between the marks is a tab, with all that stands below it. */
function tabsOf(tokens: Token[], follow: Follow): Tab[] {
  const starts = tokens.flatMap((one, i) => (one.type === "heading" ? [i] : []));
  return starts.map((from, i) => {
    const { text, anchor } = tokens[from] as HeadingToken;
    return { title: text, anchor, content: <Text tokens={tokens.slice(from + 1, starts[i + 1])} follow={follow} /> };
  });
}
/** Pieces between `tabs` and `end`. The list of headings beside a page leaves them out, because one tab is open. */
export function* piecesOf(
  tokens: Token[],
): Generator<{ kind: "block" | "cards"; token: Token } | { kind: "tabs"; tokens: Token[] }> {
  for (let i = 0; i < tokens.length; i++) {
    const mark = markOf(tokens[i]);
    if (mark === "tabs") {
      const end = tokens.findIndex((one, at) => at > i && markOf(one) === "end");
      yield { kind: "tabs", tokens: tokens.slice(i + 1, end) };
      i = end;
    } else if (mark === "cards") {
      while (tokens[++i]?.type !== "table");
      yield { kind: "cards", token: tokens[i]! };
    } else yield { kind: "block", token: tokens[i]! };
  }
}

/** A page of Markdown as elements. Nothing of it reaches the browser as HTML text. */
export const Text = ({ tokens, follow }: { tokens: Token[]; follow: Follow }): ReactNode =>
  inARow(
    [...piecesOf(tokens)].map((piece) => {
      if (piece.kind === "tabs") {
        const tabs = tabsOf(piece.tokens, follow);
        return <Tabbed label={tabs.map(({ title }) => title).join(", ")} tabs={tabs} />;
      }
      if (piece.kind === "cards") return <Cards rows={(piece.token as Tokens.Table).rows} follow={follow} />;
      return block(piece.token, follow);
    }),
  );

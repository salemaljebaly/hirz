"use client";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/parts";
import { useNumbers } from "@/lib/format";

type Rows = { columns: string[]; rows: (string | null)[][]; changed: number | null; more: boolean };
export type Said = {
  tables?: Rows[];
  output?: string;
  code?: number | null;
  more?: boolean;
  error?: string;
  refused?: true;
};

/** A rule kept the command from the server. */
export function NotPassed({ why }: { why: string }) {
  const t = useTranslations("accounts");
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone="warn">{t("notPassed")}</Badge>
      <bdi className="text-[13px] text-muted">{why}</bdi>
    </span>
  );
}

/** What a database or a server answered to one command. */
export function AnswerOf({ said }: { said: Said }) {
  const t = useTranslations("accounts");
  if (said.error && said.refused) return <NotPassed why={said.error} />;
  if (said.error)
    return (
      <p dir="auto" className="rounded-lg bg-bad-soft px-3 py-2 break-words whitespace-pre-wrap text-bad">
        {said.error}
      </p>
    );
  if (said.tables)
    return (
      <>
        {said.tables.map((table, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an answer does not change
          <AnswerTable key={index} table={table} />
        ))}
        {said.tables.length === 0 && <p className="text-muted">{t("done")}</p>}
      </>
    );
  return (
    <>
      {said.output ? (
        <pre dir="ltr" className="max-h-96 overflow-auto rounded-lg bg-sunken px-3 py-2 font-mono text-[13px]">
          {said.output}
        </pre>
      ) : (
        <p className="text-muted">{t("done")}</p>
      )}
      {!!said.code && <p className="text-[13px] text-bad">{t("code", { code: String(said.code) })}</p>}
      {said.more && <p className="text-[13px] text-muted">{t("moreText")}</p>}
    </>
  );
}

function AnswerTable({ table: { columns, rows, changed, more } }: { table: Rows }) {
  const t = useTranslations("accounts");
  const { count } = useNumbers();
  return (
    <div className="grid gap-1.5">
      {columns.length > 0 && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a table that scrolls has to be reached with the keyboard
        <div dir="ltr" tabIndex={0} className="max-h-96 overflow-auto rounded-lg border border-line">
          <table className="w-full border-collapse font-mono text-[13px]">
            <thead className="sticky top-0 bg-sunken">
              <tr>
                {columns.map((name, index) => (
                  <th
                    // biome-ignore lint/suspicious/noArrayIndexKey: two columns may have one name
                    key={index}
                    scope="col"
                    className="border-b border-line px-3 py-1.5 text-start font-medium whitespace-nowrap"
                  >
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: an answer does not change
                <tr key={index} className="border-b border-line last:border-0">
                  {row.map((cell, index) => (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: an answer does not change
                      key={index}
                      className="max-w-md truncate px-3 py-1.5 whitespace-pre"
                      title={cell ?? undefined}
                    >
                      {cell ?? <span className="text-faint">null</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[13px] text-muted">
        {changed !== null && !columns.length ? t("changed", { count: changed }) : t("rows", { count: rows.length })}
        {more && ` · ${t("moreRows", { count: count(rows.length) })}`}
      </p>
    </div>
  );
}

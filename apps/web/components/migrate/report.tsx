"use client";
import type { Answer, contract, LeftoverKind } from "@hirz/contracts";
import { ArrowRight, ChevronRight, CircleCheck, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge, Card } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";

export type Report = Answer<typeof contract.migrations.compare>;
type Row = Report["environments"][number];
const counts = ["create", "update", "keep", "same"] as const;

/** What the move does, or did: how much, what is called differently, and what stays behind. */
export function MoveReport({ report }: { report: Report }) {
  const t = useTranslations("migrate.report");
  const groups = [...Map.groupBy(report.leftovers, ({ kind }) => kind)] as [LeftoverKind, Report["leftovers"]][];
  return (
    <div className="grid gap-5">
      <Table<Row>
        label={t("environments")}
        rows={report.environments}
        rowKey={(row) => row.slug}
        empty={null}
        columns={[
          {
            key: "environment",
            title: t("environment"),
            className: "w-full",
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {row.name}
                <bdi className="font-mono text-[13px] font-normal text-muted">{row.slug}</bdi>
                {row.isNew && !report.written && <Badge tone="brand">{t("isNew")}</Badge>}
                {row.needsApproval && <Badge tone="warn">{t("needsApproval")}</Badge>}
              </span>
            ),
          },
          { key: "there", title: t("there"), end: true, className: "tabular-nums", cell: (row) => row.there },
          ...counts
            .filter((key) => key === "create" || report.environments.some((row) => row[key]))
            .map((key) => ({
              key,
              title: t(key),
              end: true,
              className: "tabular-nums",
              cell: (row: Row) => row[key],
            })),
          ...(report.written
            ? [
                {
                  key: "check",
                  title: t("check"),
                  className: "whitespace-nowrap",
                  cell: ({ check }: Row) =>
                    check?.matches ? (
                      <Badge tone="good">
                        <CircleCheck className="size-3" aria-hidden />
                        {t("matches", { count: check.here.count })}
                      </Badge>
                    ) : (
                      <Badge tone="warn">{t("waits")}</Badge>
                    ),
                },
              ]
            : []),
        ]}
      />
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
        {(["folders", "imports", "references"] as const)
          .filter((key) => report[key])
          .map((key) => (
            <li key={key}>{t(key, { count: report[key] })}</li>
          ))}
        {report.tags.length > 0 && <li>{t("tags", { count: report.tags.length })}</li>}
      </ul>
      {report.renamed.length > 0 && (
        <section className="grid gap-2">
          <h2 className="font-semibold">{t("renamed")}</h2>
          <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface">
            {report.renamed.map(({ kind, from, to, where }) => (
              <li key={`${kind} ${where} ${from}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <Badge>{t(`kinds.${kind}`)}</Badge>
                <span dir="ltr" className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-[13px]">
                  <span className="text-muted">{where}</span>
                  {from}
                  <ArrowRight className="size-3.5 text-muted" aria-hidden />
                  {to}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.length > 0 && (
        <section className="grid gap-2">
          <h2 className="flex items-center gap-2 font-semibold">
            <TriangleAlert className="size-4 text-warn" aria-hidden />
            {t("leftovers")}
          </h2>
          <Card className="divide-y divide-line">
            {groups.map(([kind, items]) => (
              <details key={kind} className="group px-4 py-3">
                <summary className="flex cursor-pointer items-center gap-2">
                  <ChevronRight
                    className="flip size-4 shrink-0 text-muted transition-transform group-open:rotate-90"
                    aria-hidden
                  />
                  <span className="grow">{t(`left.${kind}`)}</span>
                  <Badge>{items.length}</Badge>
                </summary>
                <ul className="mt-2 grid max-h-48 gap-1 overflow-y-auto text-[13px] text-muted">
                  {items.map(({ name, where, count }) => (
                    <li key={`${name} ${where}`}>
                      <bdi className="font-mono break-all">
                        {[name, where, count && `(${count})`].filter(Boolean).join("  ")}
                      </bdi>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

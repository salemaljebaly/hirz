"use client";
import { type Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Code, Empty, Page } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useEventName } from "@/lib/words";

type Row = Answer<typeof contract.server.events>["items"][number];

export default function ServerLogPage() {
  const t = useTranslations("server.log");
  const text = useErrorText();
  const eventName = useEventName();
  const { full } = useDates();
  const { rows, error, retry, ...list } = usePages(contract.server.events);
  return (
    <Page title={t("title")} description={t("text")}>
      <Table<Row>
        label={t("title")}
        rows={rows as Row[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={<Empty title={t("none")} />}
        columns={[
          {
            key: "what",
            title: t("what"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <span className="font-medium">{eventName(row.action)}</span>
                <span className="text-[13px] text-muted">
                  <bdi>{row.target}</bdi>
                  {typeof row.details.reason === "string" && (
                    <>
                      {": "}
                      <bdi>{row.details.reason}</bdi>
                    </>
                  )}
                </span>
              </div>
            ),
          },
          { key: "who", title: t("who"), className: "whitespace-nowrap", cell: (row) => row.actor },
          { key: "from", title: t("from"), cell: (row) => <Code>{row.ip}</Code> },
          {
            key: "when",
            title: t("when"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => full(row.at),
          },
        ]}
      />
    </Page>
  );
}

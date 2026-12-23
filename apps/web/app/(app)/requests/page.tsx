"use client";
import { contract } from "@hirz/contracts";
import { Inbox, KeyRound } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AskForAccess } from "@/components/requests/ask";
import { type ApprovalRequest, Status } from "@/components/requests/status";
import { Button } from "@/components/ui/button";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";

export default function RequestsPage() {
  const t = useTranslations("requests");
  const text = useErrorText();
  const { ago, full } = useDates();
  const { actor } = useSession();
  const [state, setState] = useState<"open" | "closed">("open");
  const [asking, setAsking] = useState(false);
  const { rows, error, retry, ...list } = usePages(contract.requests.list, { query: { state } });
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        <Button look="primary" icon={<KeyRound className="size-4" />} onClick={() => setAsking(true)}>
          {t("ask")}
        </Button>
      }
    >
      <Tabs
        label={t("title")}
        value={state}
        onChange={setState}
        tabs={(["open", "closed"] as const).map((value) => ({ value, title: t(`states.${value}`) }))}
      />
      <Table<ApprovalRequest>
        label={t("title")}
        rows={rows as ApprovalRequest[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={
          <Empty icon={<Inbox />} title={t(`empty.${state}`)}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "what",
            title: t("what"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/requests/${row.project.slug}/${row.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {row.reason || t(`kinds.${row.kind}`)}
                  </Link>
                  {row.mayReview && row.status === "open" && <Badge tone="brand">{t("yours")}</Badge>}
                </span>
                <span className="text-[13px] text-muted">
                  {t(`kinds.${row.kind}`)} · {row.project.name}
                  {row.environment && (
                    <>
                      {" · "}
                      <span dir="ltr">{row.environment}</span>
                    </>
                  )}
                </span>
              </div>
            ),
          },
          {
            key: "who",
            title: t("who"),
            className: "whitespace-nowrap",
            cell: (row) => (row.requester.id === actor.id ? t("me") : row.requester.name),
          },
          { key: "status", title: t("status"), cell: (row) => <Status request={row} /> },
          {
            key: "when",
            title: t("when"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => (
              <time dateTime={row.createdAt} title={full(row.createdAt)}>
                {ago(row.createdAt)}
              </time>
            ),
          },
        ]}
      />
      {asking && <AskForAccess onClose={() => setAsking(false)} />}
    </Page>
  );
}

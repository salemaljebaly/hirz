"use client";
import { type Answer, contract } from "@hirz/contracts";
import { ShieldQuestion } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge, Empty, type Tone } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";

type Ask = Answer<typeof contract.agentAsks.list>["items"][number];
const tones: Record<Ask["state"], Tone> = {
  open: "brand",
  approved: "good",
  used: "good",
  refused: "bad",
  expired: "neutral",
};
export function AskState({ state }: { state: Ask["state"] }) {
  const t = useTranslations("agentWork");
  return <Badge tone={tones[state]}>{t(`askStates.${state}`)}</Badge>;
}

/** What agents want to do and need a person for. */
export function Asks() {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const { ago } = useDates();
  const [state, setState] = useState<"open" | "decided">("open");
  const { rows, error, retry, ...list } = usePages(contract.agentAsks.list, { query: { state } }, 5000);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Select
        label={common("status")}
        className="w-44"
        value={state}
        onChange={setState}
        options={(["open", "decided"] as const).map((value) => ({ value, label: t(`askLists.${value}`) }))}
      />
      <Table<Ask>
        label={t(`askLists.${state}`)}
        rows={rows as Ask[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={
          <Empty icon={<ShieldQuestion />} title={t(`noAsks.${state}`)}>
            {t("noAsksText")}
          </Empty>
        }
        columns={[
          {
            key: "what",
            title: t("request"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <Link
                  href={`/approvals/${row.id}`}
                  className="font-mono text-[13px] font-medium break-all underline-offset-4 hover:underline"
                >
                  <bdi>{row.title}</bdi>
                </Link>
                <span className="text-[13px] text-muted">
                  <bdi>{row.session.name}</bdi> · <bdi>{row.session.holder}</bdi> · {row.project.name}
                </span>
              </div>
            ),
          },
          { key: "state", title: common("status"), cell: (row) => <AskState state={row.state} /> },
          {
            key: "when",
            title: t("when"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => <time dateTime={row.createdAt}>{ago(row.createdAt)}</time>,
          },
        ]}
      />
    </div>
  );
}

"use client";
import { type Answer, accountSessionStates, contract } from "@hirz/contracts";
import { Clapperboard } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { Badge, Empty } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { SessionDetails } from "./details";

export type Session = Answer<typeof contract.accountSessions.get>;
export const SessionState = ({ of }: { of: Session }) => {
  const t = useTranslations("accounts");
  return of.state === "active" ? (
    <Badge tone="good">{t("is.active")}</Badge>
  ) : (
    <Badge tone={of.ended?.why === "failed" ? "bad" : "neutral"}>{t(`why.${of.ended?.why ?? "closed"}`)}</Badge>
  );
};

export function SessionList() {
  const t = useTranslations("accounts");
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<Session["state"] | "all">("all");
  const [shown, setShown] = useState(useSearchParams().get("session") ?? undefined);
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(
    contract.accountSessions.list,
    { project: project.slug, query: { state, ...(wanted && { search: wanted }) } },
    5000,
  );
  const narrowed = !!search || state !== "all";
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("search")} className="grow sm:max-w-xs" />
        <Select
          label={t("state")}
          value={state}
          onChange={setState}
          className="w-44"
          options={(["all", ...accountSessionStates] as const).map((value) => ({ value, label: t(`is.${value}`) }))}
        />
      </div>
      <Table<Session>
        label={t("sessions")}
        rows={rows as Session[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        onRow={(row) => setShown(row.id)}
        empty={
          <Empty icon={<Clapperboard />} title={t(narrowed ? "nothing" : "noSessions")}>
            {!narrowed && t("noSessionsText")}
          </Empty>
        }
        columns={[
          {
            key: "account",
            title: t("account"),
            className: "w-full",
            cell: (row) => (
              <span className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-start font-medium underline-offset-4 hover:underline"
                    onClick={(event) => {
                      event.stopPropagation();
                      setShown(row.id);
                    }}
                  >
                    <bdi>{row.account.name}</bdi>
                  </button>
                  <SessionState of={row} />
                  {row.refused > 0 && <Badge tone="warn">{t("refused", { count: row.refused })}</Badge>}
                </span>
                <span className="text-[13px] text-muted">
                  {row.account.title}
                  {row.reason && (
                    <>
                      {" · "}
                      <bdi>{row.reason}</bdi>
                    </>
                  )}
                </span>
              </span>
            ),
          },
          { key: "who", title: t("who"), className: "whitespace-nowrap", cell: (row) => <bdi>{row.who.name}</bdi> },
          {
            key: "when",
            title: t("started"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <time className="text-muted" dateTime={row.startedAt} title={full(row.startedAt)}>
                {ago(row.startedAt)}
              </time>
            ),
          },
        ]}
      />
      {shown && <SessionDetails id={shown} onClose={() => setShown(undefined)} />}
    </>
  );
}

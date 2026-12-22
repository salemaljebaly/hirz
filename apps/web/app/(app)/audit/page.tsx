"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Download, ScrollText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { Streams } from "@/components/audit/streams";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuLink } from "@/components/ui/menu";
import { Badge, Code, Empty, Page, type Tone } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { MoreOptions, useAdvanced } from "@/lib/advanced";
import { useApi, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useView } from "@/lib/use-view";
import { useEventName } from "@/lib/words";

type Event = Answer<typeof contract.audit.list>["items"][number];
const outcomes = ["allowed", "refused", "failed", "unknown"] as const;
const tones: Record<Event["outcome"], Tone> = {
  allowed: "neutral",
  refused: "warn",
  failed: "bad",
  unknown: "bad",
};
const periods = { all: 0, hour: 1, day: 24, week: 168, month: 720 };

export default function AuditPage() {
  const t = useTranslations("audit");
  const { can } = useSession();
  const [advanced] = useAdvanced();
  const manage = can("audit.manage");
  const { data: streams } = useApi(contract.audit.streams, {}, { enabled: manage });
  const [view, setView] = useView<"events" | "streams">("events");
  const withStreams = manage && (advanced || !!streams?.items.length);
  return (
    <Page title={t("title")} description={t("text")}>
      {withStreams && (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={[
            { value: "events", title: t("events") },
            { value: "streams", title: t("streams.title") },
          ]}
        />
      )}
      {withStreams && view === "streams" ? <Streams /> : <Events />}
      {manage && <MoreOptions what={t("moreWhat")} />}
    </Page>
  );
}

function Events() {
  const t = useTranslations("audit");
  const text = useErrorText();
  const actionName = useEventName();
  const { ago, full } = useDates();
  const { data: projects } = useApi(contract.projects.list);
  const [outcome, setOutcome] = useState("all");
  const [project, setProject] = useState("all");
  const [period, setPeriod] = useState<{ name: keyof typeof periods; from?: string }>({
    name: "all",
  });
  const [open, setOpen] = useState<Event>();
  const [search, setSearch] = useState("");
  const wanted = useDeferredValue(search.trim());
  const filter: Record<string, string> = {
    ...(wanted.length >= 3 && { search: wanted }),
    ...(outcome !== "all" && { outcome }),
    ...(project !== "all" && { project }),
    ...(period.from && { from: period.from }),
  };
  const { rows, error, retry, ...list } = usePages(contract.audit.list, { query: filter });
  const file = (format: string) => `/v1/audit/export?${new URLSearchParams({ ...filter, format })}`;
  const projectName = (id: string | null) => projects?.items.find((p) => p.id === id)?.name;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("search")} className="w-full sm:w-64" />
        <Select
          label={t("outcome")}
          className="w-44"
          value={outcome}
          onChange={setOutcome}
          options={[
            { value: "all", label: t("everyOutcome") },
            ...outcomes.map((o) => ({ value: o as string, label: t(`outcomes.${o}`) })),
          ]}
        />
        <Select
          label={t("project")}
          className="w-48"
          value={project}
          onChange={setProject}
          options={[
            { value: "all", label: t("everyProject") },
            ...(projects?.items ?? []).map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
        <Select
          label={t("period")}
          className="w-40"
          value={period.name}
          onChange={(name) =>
            setPeriod({
              name,
              ...(periods[name] && {
                from: new Date(Date.now() - periods[name] * 3_600_000).toISOString(),
              }),
            })
          }
          options={(Object.keys(periods) as (keyof typeof periods)[]).map((p) => ({
            value: p,
            label: t(`periods.${p}`),
          }))}
        />
        <Menu
          trigger={
            <Button className="ms-auto" icon={<Download className="size-4" />}>
              {t("export")}
            </Button>
          }
        >
          {(["csv", "jsonl"] as const).map((format) => (
            <MenuLink key={format} link={<a href={file(format)} download />}>
              {t(`formats.${format}`)}
            </MenuLink>
          ))}
        </Menu>
      </div>
      <Table<Event>
        label={t("title")}
        rows={rows as Event[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        onRow={setOpen}
        empty={<Empty icon={<ScrollText />} title={t("empty")} />}
        columns={[
          {
            key: "action",
            title: t("what"),
            className: "w-full",
            cell: (row) => (
              <div className="grid justify-items-start">
                <button
                  type="button"
                  onClick={() => setOpen(row)}
                  className="text-start font-medium underline-offset-4 hover:underline"
                >
                  {actionName(row.action)}
                </button>
                {(row.target || row.projectId) && (
                  <span className="flex flex-wrap gap-x-2 text-[13px] text-muted">
                    {projectName(row.projectId)}
                    {row.target && (
                      <span dir="ltr" className="break-all">
                        {row.target}
                      </span>
                    )}
                  </span>
                )}
              </div>
            ),
          },
          {
            key: "who",
            title: t("who"),
            className: "whitespace-nowrap",
            cell: (row) => row.actor.name,
          },
          {
            key: "outcome",
            title: t("outcome"),
            cell: (row) => <Badge tone={tones[row.outcome]}>{t(`outcomes.${row.outcome}`)}</Badge>,
          },
          {
            key: "at",
            title: t("when"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => (
              <time dateTime={row.at} title={full(row.at)}>
                {ago(row.at)}
              </time>
            ),
          },
        ]}
      />
      {open && (
        <Dialog
          open
          wide
          onClose={() => setOpen(undefined)}
          title={actionName(open.action)}
          description={full(open.at)}
        >
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
            {(
              [
                ["action", open.action],
                ["who", open.actor.name],
                ["behalf", open.onBehalfOf],
                ["project", projectName(open.projectId)],
                ["target", open.target],
                ["address", open.ip],
                ["client", open.client],
                ["request", open.requestId],
              ] as const
            ).map(
              ([key, value]) =>
                value && (
                  <div key={key} className="contents">
                    <dt className="text-muted">{t(`fields.${key}`)}</dt>
                    <dd className="break-all">{key === "who" || key === "project" ? value : <Code>{value}</Code>}</dd>
                  </div>
                ),
            )}
          </dl>
          {Object.keys(open.details).length > 0 && (
            <pre dir="ltr" className="mt-4 overflow-x-auto rounded-lg bg-sunken p-3 font-mono text-[13px]">
              {JSON.stringify(open.details, null, 2)}
            </pre>
          )}
        </Dialog>
      )}
    </>
  );
}

"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Bot, CircleStop, OctagonX } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { Button } from "@/components/ui/button";
import { Confirm, Drawer } from "@/components/ui/dialog";
import { Badge, Code, Empty, type Tone } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { apart } from "@/lib/text";

type Session = Answer<typeof contract.agentSessions.list>["items"][number];
type Request = Answer<typeof contract.agentSessions.requests>["items"][number];
const states = ["running", "over"] as const;

/** Agents that work now, or that did. Each can be cut off, and all of them at once. */
export function Sessions() {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const { ago } = useDates();
  const [state, setState] = useState<(typeof states)[number]>("running");
  const [looking, setLooking] = useState<Session>();
  const [stopping, setStopping] = useState<Session | "all">();
  const { rows, error, retry, ...list } = usePages(contract.agentSessions.list, { query: { state } }, 3000);
  const close = () => setStopping(undefined);
  const stop = useChange(contract.agentSessions.stop, { onDone: close });
  const stopAll = useChange(contract.agentSessions.stopAll, {
    onDone: ({ stopped }) => {
      say(t("stoppedAll", { count: stopped }));
      close();
    },
  });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select
          label={common("status")}
          className="w-44"
          value={state}
          onChange={setState}
          options={states.map((value) => ({ value, label: t(`states.${value}`) }))}
        />
        {state === "running" && rows.length > 0 && (
          <Button look="danger" icon={<OctagonX className="size-4" />} onClick={() => setStopping("all")}>
            {t("stopAll")}
          </Button>
        )}
      </div>
      <Table<Session>
        label={t(`states.${state}`)}
        rows={rows as Session[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={
          <Empty icon={<Bot />} title={t(`noSessions.${state}`)}>
            {t("noSessionsText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: t("agent"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-start font-medium underline-offset-4 hover:underline"
                    onClick={() => setLooking(row)}
                  >
                    <bdi>{row.name}</bdi>
                  </button>
                  {row.parent && <Badge>{t("child")}</Badge>}
                  {row.waiting > 0 && <Badge tone="brand">{t("waits", { count: row.waiting })}</Badge>}
                </span>
                <span className="text-[13px] text-muted">
                  {row.task && (
                    <>
                      <bdi>{row.task}</bdi>
                      {" · "}
                    </>
                  )}
                  <bdi>{row.holder.name}</bdi>
                </span>
              </div>
            ),
          },
          {
            key: "bundle",
            title: t("bundle"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <Link href={`/projects/${row.project.slug}/agents`} className="underline-offset-4 hover:underline">
                <bdi>{row.bundle.name}</bdi> <span className="text-muted">{row.project.name}</span>
              </Link>
            ),
          },
          {
            key: "requests",
            title: t("requests"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <span className="flex items-center gap-2 tabular-nums">
                {row.requests}
                {row.refused > 0 && <Badge tone="warn">{t("refusedCount", { count: row.refused })}</Badge>}
              </span>
            ),
          },
          {
            key: "when",
            title: t(state === "running" ? "since" : "ended"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => (
              <time dateTime={row.endedAt ?? row.createdAt}>
                {ago(state === "running" ? row.createdAt : (row.endedAt ?? row.expiresAt))}
              </time>
            ),
          },
          ...(state === "running"
            ? [
                {
                  key: "stop",
                  title: <span className="sr-only">{common("more")}</span>,
                  end: true,
                  cell: (row: Session) => (
                    <Button
                      size="sm"
                      icon={<CircleStop className="size-3.5" />}
                      aria-label={t("stopOne", { name: row.name })}
                      onClick={() => setStopping(row)}
                    >
                      {t("stop")}
                    </Button>
                  ),
                },
              ]
            : []),
        ]}
      />
      {looking && <Requests session={looking} onClose={() => setLooking(undefined)} />}
      {stopping && (
        <Confirm
          open
          onClose={close}
          title={stopping === "all" ? t("stopAll") : t("stopOne", { name: stopping.name })}
          description={t(stopping === "all" ? "stopAllText" : "stopText")}
          action={t(stopping === "all" ? "stopAll" : "stop")}
          busy={stop.isPending || stopAll.isPending}
          onConfirm={() => (stopping === "all" ? stopAll.mutate({ body: {} }) : stop.mutate({ session: stopping.id }))}
        />
      )}
    </div>
  );
}

const tones: Record<Request["outcome"], Tone> = { allowed: "good", refused: "warn", waiting: "info", failed: "bad" };
const outcomes = ["any", "allowed", "refused", "waiting", "failed"] as const;

/** What one agent asked for, newest first. */
function Requests({ session, onClose }: { session: Session; onClose: () => void }) {
  const t = useTranslations("agentWork");
  const text = useErrorText();
  const { full } = useDates();
  const [typed, setTyped] = useState("");
  const [outcome, setOutcome] = useState<(typeof outcomes)[number]>("any");
  const search = useDeferredValue(typed.trim());
  const query = { ...(search && { search }), ...(outcome !== "any" && { outcome }) };
  const { rows, error, retry, ...list } = usePages(
    contract.agentSessions.requests,
    { session: session.id, query },
    session.state === "running" ? 3000 : undefined,
  );
  const { data: now } = useApi(contract.agentSessions.get, { session: session.id });
  const { services, expiresAt, endedAt, endedBy } = now ?? session;
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={<bdi>{session.name}</bdi>}
      description={[
        services.join(", ") || t("reachesNothing"),
        endedAt ? t("endedAt", { when: full(endedAt), who: endedBy ?? "—" }) : t("endsAt", { when: full(expiresAt) }),
      ]
        .map(apart)
        .join(" · ")}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div className="flex flex-wrap gap-2">
          <SearchBox value={typed} onChange={setTyped} label={t("findRequest")} className="grow" />
          <Select
            label={t("outcome")}
            className="w-40"
            value={outcome}
            onChange={setOutcome}
            options={outcomes.map((value) => ({ value, label: t(`outcomes.${value}`) }))}
          />
        </div>
        <Table<Request>
          label={t("requests")}
          rows={rows as Request[]}
          rowKey={(row) => row.id}
          {...list}
          error={error && !rows.length ? text(error) : undefined}
          onRetry={retry}
          empty={<p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("noRequests")}</p>}
          columns={[
            {
              key: "what",
              title: t("request"),
              className: "w-full",
              cell: (row) => (
                <div className="grid gap-0.5">
                  <Code className="break-all">
                    <span className="font-semibold">{row.method}</span> {row.target}
                  </Code>
                  {(row.reason || row.tool) && (
                    <span className="text-[13px] text-muted" dir="ltr">
                      {[row.tool, row.reason].filter(Boolean).map(apart).join(" · ")}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: "outcome",
              title: t("outcome"),
              className: "whitespace-nowrap",
              cell: (row) => (
                <Badge tone={tones[row.outcome]}>
                  {t(`outcomes.${row.outcome}`)}
                  {row.status ? ` ${row.status}` : ""}
                </Badge>
              ),
            },
            {
              key: "at",
              title: t("when"),
              className: "whitespace-nowrap text-muted",
              cell: (row) => <time dateTime={row.at}>{full(row.at)}</time>,
            },
          ]}
        />
      </div>
    </Drawer>
  );
}

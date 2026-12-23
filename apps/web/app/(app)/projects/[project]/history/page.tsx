"use client";
import { type Answer, contract } from "@hirz/contracts";
import { ArrowRight, Eye, History, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Changes } from "@/components/secrets/changes";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { FileName } from "@/components/ui/file";
import { Badge, Empty, Page, Skeleton } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Commit = Answer<typeof contract.secrets.commits>["items"][number];

export default function HistoryPage() {
  const t = useTranslations("history");
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [environment, setEnvironment] = useState(project.environments[0]?.slug ?? "");
  const [open, setOpen] = useState<Commit>();
  const { rows, error, retry, ...list } = usePages(contract.secrets.commits, {
    project: project.slug,
    query: { environment },
  });
  return (
    <Page title={t("title")} description={t("text")}>
      <Tabs
        label={t("environment")}
        value={environment}
        onChange={setEnvironment}
        tabs={project.environments.map((e) => ({ value: e.slug, title: e.name }))}
      />
      <Table<Commit>
        label={t("title")}
        rows={rows as Commit[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        onRow={setOpen}
        empty={
          <Empty icon={<History />} title={t("emptyTitle")}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "number",
            title: "#",
            cell: (row) => <span className="text-muted">{row.number}</span>,
          },
          {
            key: "message",
            title: t("message"),
            className: "w-full",
            cell: (row) => (
              <button
                type="button"
                onClick={() => setOpen(row)}
                className="text-start font-medium underline-offset-4 hover:underline"
              >
                {row.message || t("noMessage")}
              </button>
            ),
          },
          { key: "changes", title: t("changes"), cell: (row) => <Badge>{row.changes}</Badge> },
          {
            key: "actor",
            title: t("who"),
            className: "whitespace-nowrap",
            cell: (row) => row.actor.name,
          },
          {
            key: "at",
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
      {open && <CommitDrawer commit={open} onClose={() => setOpen(undefined)} />}
    </Page>
  );
}

function CommitDrawer({ commit, onClose }: { commit: Commit; onClose: () => void }) {
  const t = useTranslations("history");
  const secrets = useTranslations("secrets");
  const project = useProject();
  const { full } = useDates();
  const [reveal, setReveal] = useState(false);
  const [plan, setPlan] = useState<Answer<typeof contract.secrets.rollback>>();
  const { data } = useApi(
    contract.secrets.commit,
    { project: project.slug, commit: commit.id, query: { reveal } },
    { keep: true },
  );
  const rollback = useChange(contract.secrets.rollback, {
    onDone: (answer) => {
      if (!answer.applied && !answer.request) return setPlan(answer);
      say(answer.request ? secrets("sentForApproval") : t("rolledBack"));
      onClose();
    },
  });
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={plan ? t("rollbackTitle", { number: commit.number }) : commit.message || t("noMessage")}
      description={plan ? t("rollbackText") : `${commit.actor.name} · ${full(commit.createdAt)}`}
    >
      {plan ? (
        <>
          <Changes changes={plan.changes} />
          <DialogActions onCancel={() => setPlan(undefined)}>
            <Button
              look="primary"
              busy={rollback.isPending}
              disabled={!plan.changes.length}
              onClick={() => rollback.mutate({ project: project.slug, commit: commit.id, body: { apply: true } })}
            >
              {t("rollbackAction")}
            </Button>
          </DialogActions>
        </>
      ) : !data ? (
        <Skeleton className="h-32" />
      ) : (
        <>
          <ul className="grid gap-2">
            {data.differences.map((d) => (
              <li key={`${d.path}${d.name}`} className="grid gap-2 rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={d.kind === "create" ? "good" : d.kind === "delete" ? "bad" : "warn"}>
                    {t(`kinds.${d.kind}`)}
                  </Badge>
                  <span dir="ltr" className="font-mono text-[13px]">
                    {d.renamedFrom && d.renamedFrom !== d.name ? `${d.renamedFrom} → ${d.name}` : d.name}
                  </span>
                  {d.path !== "/" && (
                    <span dir="ltr" className="text-[13px] text-muted">
                      {d.path}
                    </span>
                  )}
                </div>
                {reveal && d.kind !== undefined && (
                  <div className="grid items-center gap-2 font-mono text-[13px] sm:grid-cols-[1fr_auto_1fr]" dir="ltr">
                    <pre className="max-h-40 overflow-auto rounded-md bg-bad-soft p-2 whitespace-pre-wrap break-all">
                      {d.files.before ? <FileName file={d.files.before} /> : (d.before ?? "–")}
                    </pre>
                    <ArrowRight className="mx-auto size-4 text-faint max-sm:rotate-90" aria-hidden />
                    <pre className="max-h-40 overflow-auto rounded-md bg-good-soft p-2 whitespace-pre-wrap break-all">
                      {d.files.after ? <FileName file={d.files.after} /> : (d.after ?? "–")}
                    </pre>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            {!reveal && project.can("secrets.read") && (
              <Button icon={<Eye className="size-4" />} onClick={() => setReveal(true)}>
                {t("showValues")}
              </Button>
            )}
            {project.can("secrets.rollback") && (
              <Button
                icon={<RotateCcw className="size-4" />}
                busy={rollback.isPending}
                onClick={() => rollback.mutate({ project: project.slug, commit: commit.id, body: {} })}
              >
                {t("rollback")}
              </Button>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

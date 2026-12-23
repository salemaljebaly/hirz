"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Activity } from "lucide-react";
import { useTranslations } from "next-intl";
import { Empty, Notice, Skeleton } from "@/components/ui/parts";
import { useApi, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type ProjectEvent = Answer<typeof contract.events.list>["items"][number];
type Data = Record<string, unknown> & { changes?: { name: string; path: string; change: string }[]; more?: number };

/** What just happened, newest first. It fills itself while somebody looks. */
export function EventList() {
  const t = useTranslations("happened");
  const text = useErrorText();
  const project = useProject();
  const { data, error } = useApi(
    contract.events.list,
    { project: project.slug, query: { last: "true", limit: "100" } },
    { refetchInterval: 4000 },
  );
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64 rounded-xl" />;
  if (!data.items.length)
    return (
      <Empty icon={<Activity />} title={t("empty")}>
        {t("emptyText")}
      </Empty>
    );
  return (
    <>
      <ol className="divide-y divide-line rounded-xl border border-line bg-surface">
        {[...data.items].reverse().map((event) => (
          <Line key={event.id} event={event} />
        ))}
      </ol>
      <p className="text-[13px] text-muted">{t("kept")}</p>
    </>
  );
}

function Line({ event }: { event: ProjectEvent }) {
  const t = useTranslations("happened");
  const { ago, full } = useDates();
  const { changes = [], more = 0, ...data } = event.data as Data;
  const names = {
    ...Object.fromEntries(Object.entries(data).filter(([, value]) => typeof value === "string")),
    who: event.by.name,
    name: String(data.name ?? ""),
    environment: String(data.environment ?? ""),
    requester: String(data.requester ?? ""),
    count: Number(data.count ?? changes.length + more),
    days: Number(data.days),
  };
  const says = (): string => {
    switch (event.kind) {
      case "request.opened":
        if (data.kind === "certificate") return t("request_opened_certificate", names);
        return t(data.kind === "access" ? "request_opened_access" : "request_opened", names);
      case "request.closed":
        return t(data.emergency ? "request_glass" : `request_closed.${data.status as "merged"}`, names);
      default:
        return t(event.kind.replace(".", "_") as "sync_failed", names);
    }
  };
  return (
    <li className="grid gap-1 px-4 py-3">
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="min-w-0 grow">{says()}</span>
        <time dateTime={event.at} title={full(event.at)} className="text-[13px] text-muted">
          {ago(event.at)}
        </time>
      </span>
      {changes.length > 0 && (
        <bdi className="font-mono text-[13px] break-all text-muted">
          {changes
            .slice(0, 6)
            .map(({ path, name }) => (path === "/" ? name : `${path}/${name}`))
            .join(", ")}
          {names.count > 6 && ` +${names.count - 6}`}
        </bdi>
      )}
      {typeof data.problem === "string" && <Notice tone="bad">{data.problem}</Notice>}
    </li>
  );
}

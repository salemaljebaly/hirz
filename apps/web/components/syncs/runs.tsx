"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/ui/dialog";
import { Badge, Skeleton } from "@/components/ui/parts";
import { useApi } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import type { Sync } from "./fields";
import { toneOf } from "./state";

const parts = ["created", "updated", "repaired", "deleted"] as const;

/** The last runs that changed something or failed. */
export function SyncRuns({ sync, onClose }: { sync: Sync; onClose: () => void }) {
  const t = useTranslations("syncs");
  const { ago, full } = useDates();
  const project = useProject();
  const { data } = useApi(contract.syncs.runs, { project: project.slug, sync: sync.id }, { refetchInterval: 5000 });
  return (
    <Drawer open wide onClose={onClose} title={sync.name} description={t("runsText")}>
      {!data ? (
        <Skeleton className="h-32 rounded-lg" />
      ) : !data.items.length ? (
        <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("noRuns")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((run) => (
            <li key={run.id} className="grid gap-1.5 px-3 py-2.5">
              <span className="flex flex-wrap items-center gap-2">
                <Badge tone={toneOf(run.state)}>{t(`states.${run.state}`)}</Badge>
                <time dateTime={run.at} title={full(run.at)} className="text-[13px] text-muted">
                  {ago(run.at)}
                </time>
              </span>
              {parts
                .filter((part) => run[part].length)
                .map((part) => (
                  <span key={part} className="text-[13px]">
                    {t(`ran.${part}`, { count: run[part].length })}{" "}
                    <bdi className="font-mono break-all text-muted">
                      {run[part].slice(0, 8).join(", ")}
                      {run[part].length > 8 && ` +${run[part].length - 8}`}
                    </bdi>
                  </span>
                ))}
              {run.problem && (
                <span className="text-[13px] text-bad">
                  <bdi>{run.problem}</bdi>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

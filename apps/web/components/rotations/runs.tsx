"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/ui/dialog";
import { Badge, Skeleton } from "@/components/ui/parts";
import { useApi } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import type { Rotation } from "./state";

const tones = { rotated: "good", failed: "bad", retired: "neutral" } as const;

export function RotationRuns({ rotation, onClose }: { rotation: Rotation; onClose: () => void }) {
  const t = useTranslations("rotations");
  const { ago, full } = useDates();
  const project = useProject();
  const { data } = useApi(
    contract.rotations.runs,
    { project: project.slug, rotation: rotation.id },
    { refetchInterval: 5000 },
  );
  return (
    <Drawer open wide onClose={onClose} title={rotation.name} description={t("runsText")}>
      {!data ? (
        <Skeleton className="h-32 rounded-lg" />
      ) : !data.items.length ? (
        <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("noRuns")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((run) => (
            <li key={run.id} className="grid gap-1.5 px-3 py-2.5">
              <span className="flex flex-wrap items-center gap-2">
                <Badge tone={tones[run.result]}>{t(`results.${run.result}`)}</Badge>
                <time dateTime={run.at} title={full(run.at)} className="text-[13px] text-muted">
                  {ago(run.at)}
                </time>
                <bdi className="ms-auto text-[13px] text-muted">{run.by}</bdi>
              </span>
              {run.problem && (
                <span className="text-[13px] text-bad">
                  {run.step && `${t(`steps.${run.step}`)} `}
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

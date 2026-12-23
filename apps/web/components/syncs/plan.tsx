"use client";
import { type Answer, contract, syncKinds } from "@hirz/contracts";
import { Download, Equal, EyeOff, Minus, PencilLine, Play, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Confirm, DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { Badge, Notice, Skeleton, type Tone } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import type { Sync } from "./fields";

type Plan = Answer<typeof contract.syncs.plan>;
const looks = {
  create: [Plus, "good"],
  update: [PencilLine, "warn"],
  delete: [Minus, "bad"],
  foreign: [EyeOff, "neutral"],
  same: [Equal, "neutral"],
} as const satisfies Record<Plan["changes"][number]["change"], [typeof Plus, Tone]>;
const kinds = Object.keys(looks) as (keyof typeof looks)[];

/** Exactly what would happen over there. Starting carries out this plan, or nothing. */
export function SyncPlan({ sync, onClose }: { sync: Sync; onClose: () => void }) {
  const t = useTranslations("syncs.plan");
  const text = useErrorText();
  const common = useTranslations("common");
  const project = useProject();
  const place = { project: project.slug, sync: sync.id };
  const [bringing, setBringing] = useState(false);
  const plan = useChange(contract.syncs.plan, { quiet: true });
  const start = useChange(contract.syncs.start, {
    quiet: true,
    onDone: () => {
      say(t("started"));
      onClose();
    },
  });
  const look = () => plan.mutate(place);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is made when the window opens, and again when asked for
  useEffect(look, [sync.id]);
  const { data } = plan;
  const { title } = syncKinds[sync.kind];
  const shown = kinds.flatMap((kind) => data?.changes.filter(({ change }) => change === kind) ?? []);
  const writes = data ? data.counts.create + data.counts.update + data.counts.delete : 0;
  const unsure = data?.changes.some(({ reason }) => reason === "cannot-tell");
  return (
    <Drawer open wide onClose={onClose} title={t("title", { name: title })} description={t("text")}>
      <div className="grid gap-4">
        {!!(plan.error ?? start.error) && (
          <Notice
            tone="bad"
            action={
              <Button size="sm" onClick={look}>
                {t("again")}
              </Button>
            }
          >
            {text(start.error ?? plan.error)}
          </Notice>
        )}
        {plan.isPending && (
          <div role="status" className="grid gap-2">
            <p className="text-muted">{t("reading", { name: title })}</p>
            <Skeleton className="h-40 rounded-lg" />
          </div>
        )}
        {data && !plan.isPending && (
          <>
            <div className="flex flex-wrap gap-1.5">
              {kinds
                .filter((kind) => data.counts[kind])
                .map((kind) => {
                  const [Icon, tone] = looks[kind];
                  return (
                    <Badge key={kind} tone={tone}>
                      <Icon className="size-3" aria-hidden />
                      {t(`counts.${kind}`, { count: data.counts[kind] })}
                    </Badge>
                  );
                })}
            </div>
            {!shown.length ? (
              <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("nothing")}</p>
            ) : (
              <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {shown.map(({ key, change, reason }) => {
                  const [Icon] = looks[change];
                  return (
                    <li key={key} className="flex items-center gap-2.5 px-3 py-2">
                      <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />
                      <span dir="ltr" className="truncate font-mono text-[13px]">
                        {key}
                      </span>
                      <span className="ms-auto shrink-0 text-[13px] text-muted">
                        {change === "same" ? t("counts.same", { count: 1 }) : t(`reasons.${reason}`)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {unsure && <p className="text-[13px] text-muted">{t("unsure", { name: title })}</p>}
            {data.counts.foreign > 0 && data.shows === "values" && (
              <Notice
                action={
                  <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => setBringing(true)}>
                    {t("bring")}
                  </Button>
                }
              >
                {t("foreign", { count: data.counts.foreign, name: title })}
              </Notice>
            )}
          </>
        )}
      </div>
      <DialogActions onCancel={onClose}>
        <Button
          look="primary"
          icon={<Play className="flip size-4" />}
          disabled={!data || plan.isPending}
          busy={start.isPending}
          onClick={() => data && start.mutate({ ...place, body: { plan: data.id } })}
        >
          {writes ? t("start", { count: writes }) : t("startOnly")}
        </Button>
      </DialogActions>
      {bringing && (
        <BringIn
          sync={sync}
          onClose={() => setBringing(false)}
          onDone={() => {
            setBringing(false);
            look();
          }}
        />
      )}
      <span className="sr-only" role="status">
        {data ? common("done") : ""}
      </span>
    </Drawer>
  );
}

/** Copies what is over there into the folder, so nothing is lost when a sync begins. */
export function BringIn({ sync, onClose, onDone }: { sync: Sync; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("syncs.bring");
  const secrets = useTranslations("secrets");
  const project = useProject();
  const [replace, setReplace] = useState(false);
  const bring = useChange(contract.syncs.bring, {
    onDone: ({ written, skipped, requestId }) => {
      say(requestId ? secrets("sentForApproval") : t("done", { count: written.length, skipped: skipped.length }));
      onDone();
    },
  });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("title", { name: syncKinds[sync.kind].title })}
      description={
        <span className="grid gap-3">
          {t("text", { environment: sync.environment, path: sync.path })}
          <Checkbox label={t("replace")} checked={replace} onCheckedChange={setReplace} />
        </span>
      }
      action={t("action")}
      busy={bring.isPending}
      onConfirm={() => bring.mutate({ project: project.slug, sync: sync.id, body: { replace } })}
    />
  );
}

"use client";
import { contract, syncKinds } from "@hirz/contracts";
import { Download, Ellipsis, Eye, History, Pause, PencilLine, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { Sync } from "@/components/syncs/fields";
import { SyncForm } from "@/components/syncs/form";
import { BringIn, SyncPlan } from "@/components/syncs/plan";
import { SyncRuns } from "@/components/syncs/runs";
import { moves, toneOf } from "@/components/syncs/state";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { Letters } from "@/components/ui/gallery";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty, Notice, Page, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { fieldsOf } from "@/lib/settings-fields";

type Open = { what: "edit" | "plan" | "runs" | "bring" | "remove"; sync: Sync } | { what: "new" };

export default function SyncsPage() {
  const t = useTranslations("syncs");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const manage = project.can("syncs.manage");
  const { data, error, refetch } = useApi(
    contract.syncs.list,
    { project: project.slug },
    { refetchInterval: (answer) => (answer?.items.some(moves) ? 1500 : 15_000) },
  );
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!data?.items.length && add}>
      {error && !data ? (
        <Empty title={text(error)} action={<Button onClick={() => refetch()}>{common("tryAgain")}</Button>} />
      ) : !data ? (
        <Skeleton className="h-24 rounded-xl" />
      ) : !data.items.length ? (
        <Empty icon={<RefreshCw />} title={t("empty")} action={add}>
          {t("emptyText", { count: Object.keys(syncKinds).length })}
        </Empty>
      ) : (
        <div className="grid gap-3">
          {data.items.map((sync) => (
            <SyncCard key={sync.id} sync={sync} manage={manage} onOpen={(what) => setOpen({ what, sync })} />
          ))}
        </div>
      )}
      {open?.what === "new" && <SyncForm onClose={close} onDone={(sync) => setOpen({ what: "plan", sync })} />}
      {open?.what === "edit" && (
        <SyncForm
          current={open.sync}
          onClose={close}
          onDone={(sync) => (sync.state === "new" ? setOpen({ what: "plan", sync }) : close())}
        />
      )}
      {open?.what === "plan" && <SyncPlan sync={open.sync} onClose={close} />}
      {open?.what === "runs" && <SyncRuns sync={open.sync} onClose={close} />}
      {open?.what === "bring" && <BringIn sync={open.sync} onClose={close} onDone={close} />}
      {open?.what === "remove" && <RemoveSync sync={open.sync} onClose={close} />}
    </Page>
  );
}

function SyncCard({
  sync,
  manage,
  onOpen,
}: {
  sync: Sync;
  manage: boolean;
  onOpen: (what: Exclude<Open["what"], "new">) => void;
}) {
  const t = useTranslations("syncs");
  const common = useTranslations("common");
  const { ago } = useDates();
  const project = useProject();
  const update = useChange(contract.syncs.update);
  const run = useChange(contract.syncs.run);
  const place = { project: project.slug, sync: sync.id };
  const { title } = syncKinds[sync.kind];
  const where = fieldsOf(syncKinds[sync.kind].target)
    .filter(({ main }) => main)
    .map(({ name }) => sync.target[name])
    .filter((value) => typeof value === "string" && value);
  const isNew = sync.state === "new";
  const busy = run.isPending || sync.state === "running";
  const badge = sync.removing ? "removing" : sync.paused ? "paused" : undefined;
  return (
    <RecordCard
      title={
        <>
          <Letters of={title} />
          {sync.name}
        </>
      }
      badges={
        <>
          {sync.name !== title && <Badge>{title}</Badge>}
          <Badge tone={badge ? "neutral" : toneOf(sync.state)}>{badge ? t(badge) : t(`states.${sync.state}`)}</Badge>
        </>
      }
      text={
        <>
          <bdi className="font-mono">{`${sync.environment}${sync.path === "/" ? "" : `:${sync.path}`}`}</bdi>
          {" · "}
          <bdi>{where.join(" / ") || sync.connection.name}</bdi>
          {!isNew && ` · ${t("items", { count: sync.items })}`}
          {sync.syncedAt && ` · ${t("synced", { when: ago(sync.syncedAt) })}`}
        </>
      }
      actions={
        manage &&
        !sync.removing && (
          <>
            {isNew || sync.state === "asks" || sync.state === "changed-there" ? (
              <Button size="sm" look="primary" icon={<Eye className="size-3.5" />} onClick={() => onOpen("plan")}>
                {t("look")}
              </Button>
            ) : (
              <Button
                size="sm"
                icon={<RefreshCw className="size-3.5" />}
                busy={busy}
                disabled={sync.paused}
                onClick={() => run.mutate({ ...place, body: {} })}
              >
                {t("run")}
              </Button>
            )}
            <Menu
              trigger={<IconButton label={t("more", { name: sync.name })} icon={<Ellipsis className="size-4" />} />}
            >
              <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
                {common("edit")}
              </MenuItem>
              <MenuItem icon={<Eye />} onSelect={() => onOpen("plan")}>
                {t("look")}
              </MenuItem>
              <MenuItem icon={<History />} onSelect={() => onOpen("runs")}>
                {t("runs")}
              </MenuItem>
              {sync.shows === "values" && (
                <MenuItem icon={<Download />} onSelect={() => onOpen("bring")}>
                  {t("bring.menu")}
                </MenuItem>
              )}
              {!isNew && (
                <MenuItem
                  icon={sync.paused ? <Play className="flip" /> : <Pause />}
                  onSelect={() => update.mutate({ ...place, body: { paused: !sync.paused } })}
                >
                  {t(sync.paused ? "resume" : "pause")}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                {common("remove")}
              </MenuItem>
            </Menu>
          </>
        )
      }
    >
      {!sync.paused && (sync.problem || isNew || sync.state === "changed-there" || sync.state === "asks") && (
        <Notice tone={toneOf(sync.state)}>
          <div className="grid gap-1">
            {t(`help.${sync.state}`)}
            {sync.problem && (
              <bdi className="text-[13px]">
                {sync.problem}
                {sync.keys.length > 0 && ` ${sync.keys.slice(0, 10).join(", ")}`}
              </bdi>
            )}
          </div>
        </Notice>
      )}
    </RecordCard>
  );
}

function RemoveSync({ sync, onClose }: { sync: Sync; onClose: () => void }) {
  const t = useTranslations("syncs");
  const common = useTranslations("common");
  const project = useProject();
  const [there, setThere] = useState(false);
  const { title, ...facts } = syncKinds[sync.kind];
  const remove = useChange(contract.syncs.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("remove", { name: sync.name })}
      description={
        <span className="grid gap-3">
          {t("removeText", { name: title })}
          {sync.state !== "new" && !("stays" in facts) && (
            <Checkbox label={t("removeThere", { name: title })} checked={there} onCheckedChange={setThere} />
          )}
        </span>
      }
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, sync: sync.id, query: { remove: String(there) } })}
    />
  );
}

"use client";
import { contract, rotationKinds } from "@hirz/contracts";
import { Ellipsis, History, Pause, PencilLine, Play, Plus, RotateCw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Place } from "@/components/place-fields";
import { RotationForm } from "@/components/rotations/form";
import { RotationRuns } from "@/components/rotations/runs";
import { moves, type Rotation, toneOf } from "@/components/rotations/state";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { useLasts } from "@/components/ui/duration";
import { Checkbox } from "@/components/ui/field";
import { Letters } from "@/components/ui/gallery";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Code, Notice, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Open = { what: "edit" | "runs" | "rotate" | "remove"; rotation: Rotation } | { what: "new" };

export default function RotationsPage() {
  const t = useTranslations("rotations");
  const project = useProject();
  const manage = project.can("rotations.manage");
  const result = useApi(
    contract.rotations.list,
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
    <Page title={t("title")} description={t("text")} actions={!!result.data?.items.length && add}>
      <Records
        result={result}
        icon={<RotateCw />}
        empty={t("empty")}
        emptyText={t("emptyText", { count: Object.keys(rotationKinds).length })}
        action={add}
      >
        {(rotation) => (
          <RotationCard
            key={rotation.id}
            rotation={rotation}
            manage={manage}
            onOpen={(what) => setOpen({ what, rotation })}
          />
        )}
      </Records>
      {open?.what === "new" && <RotationForm onClose={close} />}
      {open?.what === "edit" && <RotationForm current={open.rotation} onClose={close} />}
      {open?.what === "runs" && <RotationRuns rotation={open.rotation} onClose={close} />}
      {open?.what === "rotate" && <RotateNow rotation={open.rotation} onClose={close} />}
      {open?.what === "remove" && <RemoveRotation rotation={open.rotation} onClose={close} />}
    </Page>
  );
}

function RotationCard({
  rotation,
  manage,
  onOpen,
}: {
  rotation: Rotation;
  manage: boolean;
  onOpen: (what: Exclude<Open["what"], "new">) => void;
}) {
  const t = useTranslations("rotations");
  const common = useTranslations("common");
  const { ago, full } = useDates();
  const lasts = useLasts();
  const project = useProject();
  const update = useChange(contract.rotations.update);
  const { title } = rotationKinds[rotation.kind];
  const { state } = rotation;
  const paused = state === "paused";
  return (
    <RecordCard
      title={
        <>
          <Letters of={title} />
          {rotation.name}
        </>
      }
      badges={
        <>
          {rotation.name !== title && <Badge>{title}</Badge>}
          {rotation.request ? (
            <Link href={`/requests/${project.slug}/${rotation.request}`}>
              <Badge tone={toneOf(state)}>{t(`states.${state}`)}</Badge>
            </Link>
          ) : (
            <Badge tone={toneOf(state)}>{t(`states.${state}`)}</Badge>
          )}
        </>
      }
      text={
        <>
          <Place of={rotation} />
          {` · ${t("everyDays", { days: lasts(rotation.days * 86_400), at: rotation.at })}`}
          {rotation.rotatedAt && ` · ${t("rotated", { when: ago(rotation.rotatedAt) })}`}
          {rotation.nextAt && !paused && ` · ${t("next", { when: ago(rotation.nextAt) })}`}
        </>
      }
      actions={
        manage && (
          <>
            <Button
              size="sm"
              icon={<RotateCw className="size-3.5" />}
              busy={moves(rotation)}
              disabled={paused || !!rotation.request}
              onClick={() => onOpen("rotate")}
            >
              {t("rotate")}
            </Button>
            <Menu
              trigger={
                <IconButton label={common("moreFor", { name: rotation.name })} icon={<Ellipsis className="size-4" />} />
              }
            >
              <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
                {common("edit")}
              </MenuItem>
              <MenuItem icon={<History />} onSelect={() => onOpen("runs")}>
                {t("runs")}
              </MenuItem>
              <MenuItem
                icon={paused ? <Play className="flip" /> : <Pause />}
                onSelect={() =>
                  update.mutate({ project: project.slug, rotation: rotation.id, body: { paused: !paused } })
                }
              >
                {t(paused ? "resume" : "pause")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                {common("remove")}
              </MenuItem>
            </Menu>
          </>
        )
      }
    >
      <p className="text-[13px] text-muted">
        {t.rich("holds", { names: () => <Code>{Object.values(rotation.names).join(", ")}</Code> })}
        {rotation.oldEndsAt && ` ${t("oldUntil", { when: full(rotation.oldEndsAt) })}`}
      </p>
      {rotation.problem && (
        <Notice tone={state === "failing" ? "bad" : "warn"}>
          <div className="grid gap-1">
            {t("failing")}
            <bdi className="text-[13px]">{rotation.problem}</bdi>
          </div>
        </Notice>
      )}
    </RecordCard>
  );
}

function RotateNow({ rotation, onClose }: { rotation: Rotation; onClose: () => void }) {
  const t = useTranslations("rotations");
  const lasts = useLasts();
  const project = useProject();
  const [cut, setCut] = useState(false);
  const rotate = useChange(contract.rotations.rotate, {
    onDone: () => {
      say(t("started"));
      onClose();
    },
  });
  return (
    <Confirm
      open
      calm
      onClose={onClose}
      title={t("rotateTitle", { name: rotation.name })}
      description={
        <span className="grid gap-3">
          {rotation.gap ? t("gap") : t("rotateText", { time: lasts(rotation.overlap) })}
          {!rotation.gap && <Checkbox label={t("cut")} checked={cut} onCheckedChange={setCut} />}
        </span>
      }
      action={t("rotate")}
      busy={rotate.isPending}
      onConfirm={() => rotate.mutate({ project: project.slug, rotation: rotation.id, body: { cut } })}
    />
  );
}

function RemoveRotation({ rotation, onClose }: { rotation: Rotation; onClose: () => void }) {
  const t = useTranslations("rotations");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.rotations.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: rotation.name })}
      description={t("removeText")}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, rotation: rotation.id })}
    />
  );
}

"use client";
import { contract, keyFacts } from "@hirz/contracts";
import {
  Download,
  Ellipsis,
  FileKey2,
  FileSignature,
  History,
  PencilLine,
  Play,
  Plus,
  Power,
  RotateCw,
  Trash2,
  Undo2,
  Vault,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type Key, KeyForm } from "@/components/keys/form";
import { KmipClients } from "@/components/keys/kmip";
import { canSignSoftware, SignSoftware } from "@/components/keys/software";
import { canTry, ExportKey, PublicKey, TryKey } from "@/components/keys/try";
import { KeyVersions } from "@/components/keys/versions";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Open =
  | { what: "edit" | "try" | "software" | "versions" | "public" | "export" | "rotate" | "off" | "remove"; key: Key }
  | { what: "new" };

export default function KeysPage() {
  const t = useTranslations("keys");
  const project = useProject();
  const manage = project.can("keys.manage");
  const result = useApi(contract.keys.list, { project: project.slug });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!result.data?.items.length && add}>
      <Records result={result} icon={<Vault />} empty={t("empty")} emptyText={t("emptyText")} action={add}>
        {(key) => <KeyCard key={key.id} of={key} onOpen={(what) => setOpen({ what, key })} />}
      </Records>
      <KmipClients />
      {open?.what === "new" && <KeyForm onClose={close} />}
      {open?.what === "edit" && <KeyForm current={open.key} onClose={close} />}
      {open?.what === "try" && <TryKey of={open.key} onClose={close} />}
      {open?.what === "software" && <SignSoftware of={open.key} onClose={close} />}
      {open?.what === "versions" && <KeyVersions of={open.key} onClose={close} />}
      {open?.what === "public" && <PublicKey of={open.key} onClose={close} />}
      {open?.what === "export" && <ExportKey of={open.key} onClose={close} />}
      {open?.what === "rotate" && <Rotate of={open.key} onClose={close} />}
      {open?.what === "off" && <TurnOff of={open.key} onClose={close} />}
      {open?.what === "remove" && <Remove of={open.key} onClose={close} />}
    </Page>
  );
}

function KeyCard({ of: key, onOpen }: { of: Key; onOpen: (what: Exclude<Open["what"], "new">) => void }) {
  const t = useTranslations("keys");
  const common = useTranslations("common");
  const { ago, full } = useDates();
  const project = useProject();
  const place = { project: project.slug, key: key.id };
  const update = useChange(contract.keys.update);
  const restore = useChange(contract.keys.restore);
  const { title, use, public: hasPublic } = keyFacts(key.kind);
  const manage = project.can("keys.manage");
  return (
    <RecordCard
      title={<bdi>{key.name}</bdi>}
      badges={
        <>
          <Badge>
            <bdi>{title}</bdi>
          </Badge>
          {key.state !== "on" && <Badge tone={key.state === "off" ? "warn" : "bad"}>{t(`states.${key.state}`)}</Badge>}
          {/* A database that fetches its key is the reason why such a key may leave, so that is no warning. */}
          {key.kmip ? (
            <Badge tone={key.kmip.stage === "active" ? "neutral" : "warn"}>{t(`stages.${key.kmip.stage}`)}</Badge>
          ) : (
            key.exportable && <Badge tone="warn">{t("canLeave")}</Badge>
          )}
          {key.approval.length > 0 && <Badge tone="good">{t("needsYes")}</Badge>}
        </>
      }
      text={
        <>
          {t(`uses.${use}.title`)}
          {` · ${t("version", { version: key.version })}`}
          {key.nextRotationAt && key.state !== "removing" && ` · ${t("next", { when: ago(key.nextRotationAt) })}`}
        </>
      }
      actions={
        <>
          {key.state === "removing" && manage && (
            <Button
              size="sm"
              icon={<Undo2 className="flip size-3.5" />}
              busy={restore.isPending}
              onClick={() => restore.mutate(place)}
            >
              {t("restore")}
            </Button>
          )}
          {key.state === "on" && canTry(use, project.can) && (
            <Button size="sm" icon={<Play className="flip size-3.5" />} onClick={() => onOpen("try")}>
              {t("try")}
            </Button>
          )}
          <Menu
            trigger={
              <IconButton label={common("moreFor", { name: key.name })} icon={<Ellipsis className="size-4" />} />
            }
          >
            {canSignSoftware(key) && (
              <MenuItem icon={<FileSignature />} onSelect={() => onOpen("software")}>
                {t("signSoftware")}
              </MenuItem>
            )}
            <MenuItem icon={<History />} onSelect={() => onOpen("versions")}>
              {t("versions")}
            </MenuItem>
            {hasPublic && (
              <MenuItem icon={<FileKey2 />} onSelect={() => onOpen("public")}>
                {t("publicKey")}
              </MenuItem>
            )}
            {manage && key.state !== "removing" && (
              <>
                <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
                  {common("edit")}
                </MenuItem>
                {key.state === "on" && !key.kmip && (
                  <MenuItem icon={<RotateCw />} onSelect={() => onOpen("rotate")}>
                    {t("rotate")}
                  </MenuItem>
                )}
                <MenuItem
                  icon={<Power />}
                  onSelect={() =>
                    key.state === "on" ? onOpen("off") : update.mutate({ ...place, body: { state: "on" } })
                  }
                >
                  {t(key.state === "on" ? "turnOff" : "turnOn")}
                </MenuItem>
              </>
            )}
            {key.exportable && key.state === "on" && project.can("keys.export") && (
              <MenuItem icon={<Download />} onSelect={() => onOpen("export")}>
                {t("export")}
              </MenuItem>
            )}
            {manage && key.state !== "removing" && (
              <>
                <MenuSeparator />
                <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                  {common("remove")}
                </MenuItem>
              </>
            )}
          </Menu>
        </>
      }
    >
      {(key.description || key.removeAt) && (
        <div className="grid gap-0.5 text-[13px] text-muted">
          {key.description && (
            <p>
              <bdi>{key.description}</bdi>
            </p>
          )}
          {key.removeAt && <p>{t("goneAt", { when: full(key.removeAt) })}</p>}
        </div>
      )}
    </RecordCard>
  );
}

function Rotate({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const project = useProject();
  const rotate = useChange(contract.keys.rotate, {
    onDone: ({ version }) => {
      say(t("rotated", { version }));
      onClose();
    },
  });
  return (
    <Confirm
      open
      calm
      onClose={onClose}
      title={t("rotateTitle", { name: key.name })}
      description={t(keyFacts(key.kind).public ? "rotatePublicText" : "rotateText")}
      action={t("rotate")}
      busy={rotate.isPending}
      onConfirm={() => rotate.mutate({ project: project.slug, key: key.id, body: {} })}
    />
  );
}
function TurnOff({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const project = useProject();
  const update = useChange(contract.keys.update, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("offTitle", { name: key.name })}
      description={t("offText")}
      action={t("turnOff")}
      busy={update.isPending}
      onConfirm={() => update.mutate({ project: project.slug, key: key.id, body: { state: "off" } })}
    />
  );
}
function Remove({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.keys.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: key.name })}
      description={t("removeText", { days: 30 })}
      action={common("remove")}
      type={key.name}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, key: key.id })}
    />
  );
}

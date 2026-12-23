"use client";
import { contract, decoyKinds } from "@hirz/contracts";
import { Eye, Plus, Trash2, Worm } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type Decoy, DecoyForm, DecoyUses } from "@/components/decoys/form";
import { Place } from "@/components/place-fields";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Letters } from "@/components/ui/gallery";
import { Badge, Code, Notice, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Open = { what: "uses" | "remove"; decoy: Decoy } | { what: "new" };

export default function DecoysPage() {
  const t = useTranslations("decoys");
  const common = useTranslations("common");
  const { ago } = useDates();
  const project = useProject();
  const result = useApi(contract.decoys.list, { project: project.slug }, { refetchInterval: 10_000 });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const remove = useChange(contract.decoys.delete, { onDone: close });
  const add = (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!result.data?.items.length && add}>
      <Records result={result} icon={<Worm />} empty={t("empty")} emptyText={t("emptyText")} action={add}>
        {(decoy) => {
          const { title } = decoyKinds[decoy.kind];
          return (
            <RecordCard
              key={decoy.id}
              title={
                <>
                  <Letters of={title} />
                  {decoy.name}
                </>
              }
              badges={
                <>
                  {decoy.name !== title && <Badge>{title}</Badge>}
                  <Badge tone={decoy.uses ? "bad" : "good"}>{t("used", { count: decoy.uses })}</Badge>
                </>
              }
              text={
                <>
                  <Place of={decoy} />
                  {decoy.lastUse && ` · ${t("last", { when: ago(decoy.lastUse) })}`}
                  {decoy.checkedAt && ` · ${t("checked", { when: ago(decoy.checkedAt) })}`}
                </>
              }
              actions={
                <>
                  <Button
                    size="sm"
                    icon={<Eye className="size-3.5" />}
                    onClick={() => setOpen({ what: "uses", decoy })}
                  >
                    {t("who")}
                  </Button>
                  <IconButton
                    label={common("removeOne", { name: decoy.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => setOpen({ what: "remove", decoy })}
                  />
                </>
              }
            >
              <p className="text-[13px] text-muted">
                {t.rich("holds", { names: () => <Code>{decoy.names.join(", ")}</Code> })}
              </p>
              {decoy.problem && (
                <Notice tone="warn">
                  <bdi className="text-[13px]">{decoy.problem}</bdi>
                </Notice>
              )}
            </RecordCard>
          );
        }}
      </Records>
      {open?.what === "new" && <DecoyForm onClose={close} />}
      {open?.what === "uses" && <DecoyUses decoy={open.decoy} onClose={close} />}
      {open?.what === "remove" && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.decoy.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, decoy: open.decoy.id })}
        />
      )}
    </Page>
  );
}

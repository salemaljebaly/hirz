"use client";
import { type Answer, contract } from "@hirz/contracts";
import { FolderGit2, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Badge, Code, type Tone } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";

export type Repository = Answer<typeof contract.repositories.list>["items"][number];
const tones: Record<Repository["state"], Tone> = { new: "info", reading: "info", watched: "good", failing: "bad" };

export function Repositories({ items, onOpen }: { items: Repository[]; onOpen: (id: string) => void }) {
  const t = useTranslations("leaks");
  const common = useTranslations("common");
  const project = useProject();
  const { ago } = useDates();
  const [removing, setRemoving] = useState<Repository>();
  const close = () => setRemoving(undefined);
  const look = useChange(contract.repositories.look);
  const remove = useChange(contract.repositories.remove, { onDone: close });
  return (
    <div className="grid gap-3">
      {items.map((one) => (
        <RecordCard
          key={one.id}
          title={
            <>
              <FolderGit2 className="size-4 text-muted" aria-hidden />
              <a
                href={one.url}
                target="_blank"
                rel="noreferrer"
                className="break-all underline-offset-4 hover:underline"
              >
                <bdi>{one.name}</bdi>
              </a>
            </>
          }
          badges={<Badge tone={tones[one.state]}>{t(`states.${one.state}`)}</Badge>}
          text={[
            apart(one.connection.name),
            ...(one.lastLookAt ? [t("read", { count: one.commits }), t("looked", { when: ago(one.lastLookAt) })] : []),
            t(one.told ? "told" : "asking"),
          ].join(" · ")}
          actions={
            <>
              {one.open > 0 && (
                <Button size="sm" onClick={() => onOpen(one.id)}>
                  {t("found", { count: one.open })}
                </Button>
              )}
              {project.can("scanning.manage") && (
                <>
                  <IconButton
                    label={t("lookAgain", { name: one.name })}
                    icon={<RefreshCw className="size-4" />}
                    disabled={one.state === "reading" || one.state === "new"}
                    onClick={() => look.mutate({ project: project.slug, repository: one.id })}
                  />
                  <IconButton
                    label={common("removeOne", { name: one.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => setRemoving(one)}
                  />
                </>
              )}
            </>
          }
        >
          {one.partial && (
            <p className="text-[13px] text-muted">{t.rich("partial", { code: (text) => <Code>{text}</Code> })}</p>
          )}
          {one.problem && (
            <p className={one.state === "failing" ? "text-[13px] text-bad" : "text-[13px] text-warn"}>
              <bdi>{one.problem}</bdi>
            </p>
          )}
        </RecordCard>
      ))}
      {removing && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: removing.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, repository: removing.id })}
        />
      )}
    </div>
  );
}

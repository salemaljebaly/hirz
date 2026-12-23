"use client";
import { AccountRules, type Answer, contract } from "@hirz/contracts";
import { ListChecks, PencilLine, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { useLasts } from "@/components/ui/duration";
import { Field, Input } from "@/components/ui/field";
import { Badge, Notice } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

type Template = Answer<typeof contract.accountTemplates.list>["items"][number];
type Open = { what: "edit" | "remove"; template: Template } | { what: "new" };

/** What sessions may do and how long they last, for any number of accounts. */
export function TemplateList() {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const lasts = useLasts();
  const project = useProject();
  const result = useApi(contract.accountTemplates.list, { project: project.slug });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const remove = useChange(contract.accountTemplates.delete, { onDone: close });
  const add = (
    <Button icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("newTemplate")}
    </Button>
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted">{t("templatesText")}</p>
        {!!result.data?.items.length && add}
      </div>
      <Records
        result={result}
        icon={<ListChecks />}
        empty={t("noTemplates")}
        emptyText={t("noTemplatesText")}
        action={add}
      >
        {(one) => (
          <RecordCard
            key={one.id}
            title={<bdi>{one.name}</bdi>}
            badges={
              <>
                <Badge>{t("usedBy", { count: one.accounts })}</Badge>
                {one.change === "after" && <Badge tone="good">{t("changesAfter")}</Badge>}
                {one.needsReason && <Badge>{t("asksReason")}</Badge>}
                {one.show && <Badge tone="warn">{t("mayShow")}</Badge>}
                {one.agents && <Badge tone="info">{t("forAgents")}</Badge>}
              </>
            }
            text={[
              t("atMost", { time: lasts(one.minutes * 60) }),
              t("idleFor", { time: lasts(one.idle * 60) }),
              t("keptFor", { count: one.keepDays }),
              ...(one.only.length ? [t("only", { count: one.only.length })] : []),
              ...(one.never.length ? [t("never", { count: one.never.length })] : []),
            ].join(" · ")}
            actions={
              <>
                <IconButton
                  label={common("editOne", { name: one.name })}
                  icon={<PencilLine className="size-4" />}
                  onClick={() => setOpen({ what: "edit", template: one })}
                />
                <IconButton
                  label={common("removeOne", { name: one.name })}
                  icon={<Trash2 className="size-4" />}
                  disabled={one.accounts > 0}
                  onClick={() => setOpen({ what: "remove", template: one })}
                />
              </>
            }
          />
        )}
      </Records>
      {(open?.what === "new" || open?.what === "edit") && (
        <TemplateForm {...(open.what === "edit" && { current: open.template })} onClose={close} />
      )}
      {open?.what === "remove" && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.template.name })}
          description={t("removeTemplate")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, template: open.template.id })}
        />
      )}
    </>
  );
}

function TemplateForm({ current, onClose }: { current?: Template; onClose: () => void }) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const form = useSettingsForm(AccountRules, current);
  const create = useChange(contract.accountTemplates.create, { onDone: onClose, quiet: true });
  const update = useChange(contract.accountTemplates.update, { onDone: onClose, quiet: true });
  const error = create.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    // An emptied list has to be said, or the old one would stay.
    const body = { name, ...{ only: [], never: [] }, ...(form.read() as Partial<AccountRules>) };
    if (current) update.mutate({ project: project.slug, template: current.id, body });
    else create.mutate({ project: project.slug, body });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={current ? common("editOne", { name: current.name }) : t("newTemplate")}
      description={t("templateCounts")}
    >
      <form onSubmit={submit} className="grid gap-4">
        {!!error && <Notice tone="bad">{text(error)}</Notice>}
        <Field label={common("name")}>
          <Input name="name" defaultValue={current?.name ?? ""} required maxLength={100} />
        </Field>
        <SettingsFields form={form} of="template" error={error} />
        <MoreOptions what={t("moreRules")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

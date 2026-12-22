"use client";
import { type Answer, contract, type MachineKind, machineSettings } from "@hirz/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Empty, Notice } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useSession } from "@/lib/session";
import { KindSelect, useKindName } from "./kinds";

type Template = Answer<typeof contract.machineTemplates.list>["items"][number];

/** One description of a cloud account or a cluster that many machines share. */
export function SharedSettings() {
  const t = useTranslations("machines.shared");
  const common = useTranslations("common");
  const text = useErrorText();
  const kindName = useKindName();
  const { can } = useSession();
  const { data, error, isPending, refetch } = useApi(contract.machineTemplates.list);
  const [open, setOpen] = useState<Template | "new">();
  const remove = useChange(contract.machineTemplates.delete);
  const manage = can("machines.manage");
  const add = manage && (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
      {t("new")}
    </Button>
  );
  return (
    <>
      {!!data?.items.length && add}
      <Table<Template>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={
          <Empty title={t("empty")} action={add}>
            {t("text")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <button
                type="button"
                className="text-start font-medium underline-offset-4 hover:underline"
                onClick={() => setOpen(row)}
              >
                {row.name}
              </button>
            ),
          },
          { key: "kind", title: t("kind"), className: "whitespace-nowrap", cell: (row) => kindName(row.kind) },
          { key: "machines", title: t("used"), cell: (row) => row.machines },
          {
            key: "actions",
            title: <span className="sr-only">{common("more")}</span>,
            end: true,
            cell: (row) =>
              manage &&
              !row.machines && (
                <IconButton
                  label={t("delete", { name: row.name })}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => remove.mutate({ template: row.id })}
                />
              ),
          },
        ]}
      />
      {open && <TemplateDialog template={open === "new" ? null : open} onClose={() => setOpen(undefined)} />}
    </>
  );
}

function TemplateDialog({ template, onClose }: { template: Template | null; onClose: () => void }) {
  const t = useTranslations("machines.shared");
  const machines = useTranslations("machines");
  const [kind, setKind] = useState<MachineKind>(template?.kind ?? "kubernetes");
  return (
    <Dialog open wide onClose={onClose} title={template?.name ?? t("new")} description={t("text")}>
      <div className="grid gap-4">
        {!template && (
          <Field label={machines("kind")}>
            <KindSelect value={kind} onChange={setKind} without={["universal", "token"]} />
          </Field>
        )}
        <TemplateForm key={kind} kind={kind} template={template} onClose={onClose} />
      </div>
    </Dialog>
  );
}

function TemplateForm({
  kind,
  template,
  onClose,
}: {
  kind: MachineKind;
  template: Template | null;
  onClose: () => void;
}) {
  const common = useTranslations("common");
  const text = useErrorText();
  const { can } = useSession();
  const form = useSettingsForm(machineSettings[kind], template?.settings);
  const create = useChange(contract.machineTemplates.create, { onDone: onClose, quiet: true });
  const update = useChange(contract.machineTemplates.update, { onDone: onClose, quiet: true });
  const { error } = template ? update : create;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    if (template) update.mutate({ template: template.id, body: { name, settings: form.read() } });
    else create.mutate({ body: { kind, name, settings: form.read() } });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <Field label={common("name")}>
        <Input name="name" defaultValue={template?.name} required maxLength={100} />
      </Field>
      <SettingsFields form={form} of={kind} kept={!!template?.hasSecret} error={error} />
      <DialogActions onCancel={onClose}>
        {can("machines.manage") && (
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {common("save")}
          </Button>
        )}
      </DialogActions>
    </form>
  );
}

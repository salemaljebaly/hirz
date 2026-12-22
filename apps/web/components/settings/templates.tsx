"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Setting } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { useApi, useChange } from "@/lib/api";
import { useSession } from "@/lib/session";

type Template = Answer<typeof contract.templates.list>["items"][number];

/** A project that is right becomes the start of the next ones. */
export function TemplateSettings() {
  const t = useTranslations("settings.templates");
  const common = useTranslations("common");
  const { can } = useSession();
  const { data } = useApi(contract.templates.list);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Template>();
  const remove = useChange(contract.templates.delete, { onDone: () => setRemoving(undefined) });
  const manage = can("templates.manage");
  return (
    <Setting title={t("title")} description={t("text")}>
      {data?.items.map((template) => (
        <RecordCard
          key={template.id}
          title={template.name}
          badges={template.content.environments.map((e) => (
            <Badge key={e.slug}>
              <span dir="ltr">{e.slug}</span>
            </Badge>
          ))}
          text={
            template.description ||
            t("holds", { groups: template.content.groups.length, policies: template.content.policies.length })
          }
          actions={
            manage && (
              <IconButton
                label={t("remove", { name: template.name })}
                icon={<Trash2 className="size-4" />}
                onClick={() => setRemoving(template)}
              />
            )
          }
        />
      ))}
      {manage && (
        <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          {t("new")}
        </Button>
      )}
      {adding && <NewTemplate onClose={() => setAdding(false)} />}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.name })}
          description={t("removeText")}
          action={common("delete")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ template: removing.id })}
        />
      )}
    </Setting>
  );
}

function NewTemplate({ onClose }: { onClose: () => void }) {
  const t = useTranslations("settings.templates");
  const common = useTranslations("common");
  const { data: projects } = useApi(contract.projects.list);
  const [project, setProject] = useState<string | null>(null);
  const create = useChange(contract.templates.create, { onDone: onClose });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (project) create.mutate({ body: { name: form.name!, description: form.description ?? "", project } });
  };
  return (
    <Dialog open onClose={onClose} title={t("new")} description={t("newText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t("project")}>
          <Select
            label={t("project")}
            placeholder={t("choose")}
            value={project}
            onChange={setProject}
            options={(projects?.items ?? []).map((p) => ({ value: p.slug, label: p.name }))}
          />
        </Field>
        <Field label={common("name")}>
          <Input name="name" required maxLength={100} />
        </Field>
        <Field label={t("description")} optional={common("optional")}>
          <Input name="description" maxLength={300} />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" disabled={!project} busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

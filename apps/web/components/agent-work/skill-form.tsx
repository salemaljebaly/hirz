"use client";
import { type Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { useChange } from "@/lib/api";
import { useProject } from "@/lib/project";

export type Skill = Answer<typeof contract.skills.list>["items"][number];

/** How something is done here, written down once for every agent. */
export function SkillForm({ current, onClose }: { current?: Skill; onClose: () => void }) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const project = useProject();
  const create = useChange(contract.skills.create, { onDone: onClose });
  const update = useChange(contract.skills.update, { onDone: onClose });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const {
      name = "",
      description = "",
      text = "",
    } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const body = { name, description, text };
    if (current) update.mutate({ project: project.slug, skill: current.id, body });
    else create.mutate({ project: project.slug, body });
  };
  return (
    <Dialog open wide onClose={onClose} title={current?.name ?? t("newSkill")} description={t("skillText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")}>
          <Input
            name="name"
            defaultValue={current?.name}
            required
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={60}
            dir="ltr"
            spellCheck={false}
          />
        </Field>
        <Field label={t("skillWhen")} hint={t("skillWhenHint")}>
          <Input name="description" defaultValue={current?.description} required maxLength={1000} />
        </Field>
        <Field label={t("skillWhat")} hint={t("skillWhatHint")}>
          <Textarea name="text" defaultValue={current?.text} required rows={12} className="font-mono text-[13px]" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {current ? common("save") : common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { fieldProblem, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";
import { linesOf } from "./parts";

/** A root, an authority below it and a rule, from two questions. */
export function Start({ onClose }: { onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { organization } = useSession();
  const start = useChange(contract.authorities.start, {
    quiet: true,
    onDone: () => {
      say(t("started"));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    start.mutate({
      project: project.slug,
      body: { name: String(form.get("name")), permitted: linesOf(form.get("permitted")) },
    });
  };
  return (
    <Dialog open onClose={onClose} title={t("start")} description={t("startText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!start.error && !fieldProblem(start.error, "permitted") && <Notice tone="bad">{text(start.error)}</Notice>}
        <Field label={common("name")} hint={t("startNameHint")}>
          <Input name="name" required maxLength={50} defaultValue={organization?.name.slice(0, 50) ?? ""} />
        </Field>
        <Field
          label={t("permitted")}
          optional={common("optional")}
          hint={t("startPermittedHint")}
          error={fieldProblem(start.error, "permitted")}
        >
          <Textarea name="permitted" dir="ltr" rows={2} spellCheck={false} placeholder="shop.internal" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={start.isPending}>
            {t("make")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

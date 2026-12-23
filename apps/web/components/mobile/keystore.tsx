"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { fieldProblem, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";
import { FolderField } from "./folder";

/** The key of an app that is in no store yet. Nobody sees its password, and nobody has to keep it. */
export function NewKeystore({
  environment,
  path,
  onClose,
}: {
  environment: string;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations("mobile");
  const text = useErrorText();
  const project = useProject();
  const { organization } = useSession();
  const { mutate, error, isPending } = useChange(contract.mobile.android, {
    quiet: true,
    onDone: ({ request }) => {
      say(t(request ? "waits" : "new.done"));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    mutate({
      project: project.slug,
      body: { environment, path: String(form.get("path")), make: { owner: String(form.get("owner")) } },
    });
  };
  const wrong = fieldProblem(error, "make.owner");
  const place = fieldProblem(error, "path");
  return (
    <Drawer open onClose={onClose} title={t("new.title")} description={t("new.text")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!error && !wrong && !place && <Notice tone="bad">{text(error)}</Notice>}
        <Field label={t("new.owner")} hint={t("new.ownerHint")} error={wrong}>
          <Input name="owner" required maxLength={64} defaultValue={organization?.name.slice(0, 64) ?? ""} />
        </Field>
        <FolderField path={path} error={place} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={isPending}>
            {t("new.action")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

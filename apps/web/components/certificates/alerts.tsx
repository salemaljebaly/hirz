"use client";
import { contract } from "@hirz/contracts";
import { PencilLine } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { say } from "@/components/ui/toast";
import { fieldProblem, useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { linesOf } from "./parts";

/** How long before the end people hear about a certificate. The days are of the project. */
export function Alerts() {
  const t = useTranslations("certificates.alerts");
  const common = useTranslations("common");
  const format = useFormatter();
  const { certificateAlerts: days, can } = useProject();
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 className="font-semibold">{t("title")}</h2>
        <p className="max-w-prose text-muted">{t("text")}</p>
        <p>{days.length ? t("list", { days: format.list(days.map(String)) }) : t("none")}</p>
      </div>
      {can("project.update") && (
        <Button icon={<PencilLine className="size-4" />} onClick={() => setOpen(true)}>
          {common("edit")}
        </Button>
      )}
      {open && <EditAlerts onClose={() => setOpen(false)} />}
    </section>
  );
}

function EditAlerts({ onClose }: { onClose: () => void }) {
  const t = useTranslations("certificates.alerts");
  const common = useTranslations("common");
  const project = useProject();
  const update = useChange(contract.projects.update, {
    onDone: () => {
      say(common("saved"));
      onClose();
    },
  });
  const [given, setGiven] = useState(project.certificateAlerts.join(", "));
  const all = linesOf(given);
  const wrong = all.length > 10 || all.some((one) => !/^\d+$/.test(one) || +one < 1 || +one > 365);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!wrong) update.mutate({ project: project.slug, body: { certificateAlerts: all.map(Number) } });
  };
  const problem = wrong ? t("badDays") : fieldProblem(update.error, "certificateAlerts");
  return (
    <Dialog open onClose={onClose} title={t("title")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t("days")} hint={t("daysHint")} error={problem}>
          <Input value={given} onChange={(event) => setGiven(event.target.value)} dir="ltr" inputMode="numeric" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={update.isPending} disabled={wrong}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

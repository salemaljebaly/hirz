"use client";
import { type Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox, Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { Changes } from "./changes";
import { usePlace } from "./place";

export function Replicate({ onClose }: { onClose: () => void }) {
  const t = useTranslations("secrets.replicate");
  const secrets = useTranslations("secrets");
  const project = useProject();
  const place = usePlace();
  const [from, setFrom] = useState(place.environment?.slug ?? project.environments[0]?.slug ?? "");
  const [to, setTo] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [plan, setPlan] = useState<Answer<typeof contract.folders.replicate>>();
  const run = useChange(contract.folders.replicate, {
    onDone: (answer) => {
      if (!answer.applied && !answer.requests.length) return setPlan(answer);
      say(answer.requests.length ? secrets("sentForApproval") : t("done", { count: answer.changes.length }));
      onClose();
    },
  });
  const send = (apply: boolean) =>
    run.mutate({ project: project.slug, body: { from, path: place.path, to, overwrite, apply } });
  return (
    <Drawer open wide onClose={onClose} title={t("title")} description={t("text")}>
      {plan ? (
        <>
          <Changes changes={plan.changes} />
          <DialogActions onCancel={() => setPlan(undefined)}>
            <Button look="primary" busy={run.isPending} disabled={!plan.changes.length} onClick={() => send(true)}>
              {t("apply", { count: plan.changes.length })}
            </Button>
          </DialogActions>
        </>
      ) : (
        <>
          <div className="grid gap-4">
            <Field label={t("from")}>
              <Select
                label={t("from")}
                value={from}
                onChange={(next) => {
                  setFrom(next);
                  setTo(to.filter((e) => e !== next));
                }}
                options={project.environments.map((e) => ({ value: e.slug, label: e.name }))}
              />
            </Field>
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-[13px] font-medium">{t("to")}</legend>
              {project.environments
                .filter((e) => e.slug !== from)
                .map((e) => (
                  <Checkbox
                    key={e.id}
                    label={e.name}
                    checked={to.includes(e.slug)}
                    onCheckedChange={(on) => setTo(on ? [...to, e.slug] : to.filter((other) => other !== e.slug))}
                  />
                ))}
            </fieldset>
            <Checkbox label={t("overwrite")} checked={overwrite} onCheckedChange={setOverwrite} />
          </div>
          <DialogActions onCancel={onClose}>
            <Button look="primary" busy={run.isPending} disabled={!to.length} onClick={() => send(false)}>
              {t("compare")}
            </Button>
          </DialogActions>
        </>
      )}
    </Drawer>
  );
}

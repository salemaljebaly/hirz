"use client";
import { type Answer, contract, type KeyKind, type KeyUse, keyFacts, keyKindNames } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { type Step, Steps } from "@/components/access/steps";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { fieldProblem, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

export type Key = Answer<typeof contract.keys.list>["items"][number];
const uses = ["encrypt", "sign", "mac", "agree"] as const satisfies KeyUse[];
const kindsFor = (use: KeyUse) => keyKindNames.filter((kind) => keyFacts(kind).use === use);
/** Whoever signs software needs a key that the tools of others know. Everything else gets the best one. */
const signs = { software: "rsa-pkcs1-3072", other: "ed25519" } as const satisfies Record<string, KeyKind>;
const never = "never";
const times = [30, 90, 180, 365];

export function useRotationTimes() {
  const t = useTranslations("keys");
  return (current: number | null) => [
    { value: never, label: t("neverRotates") },
    ...[...new Set([...times, ...(current ? [current] : [])])]
      .sort((a, b) => a - b)
      .map((days) => ({ value: String(days), label: t("everyDays", { days }) })),
  ];
}
export const daysOf = (value: string) => (value === never ? null : Number(value));

export function KeyForm({ current, onClose }: { current?: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [advanced] = useAdvanced();
  const rotationTimes = useRotationTimes();
  const [kind, setKind] = useState<KeyKind>(current?.kind ?? "aes-256-gcm");
  const [rotates, setRotates] = useState(current?.rotateDays ? String(current.rotateDays) : never);
  const [exportable, setExportable] = useState(current?.exportable ?? false);
  const [brings, setBrings] = useState(false);
  const [steps, setSteps] = useState<Step[]>(current?.approval ?? []);
  const { use, public: hasPublic } = keyFacts(kind);
  const onDone = ({ name }: { name: string }) => {
    say(t(current ? "changed" : "made", { name }));
    onClose();
  };
  const create = useChange(contract.keys.create, { onDone, quiet: true });
  const update = useChange(contract.keys.update, { onDone, quiet: true });
  const error = create.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const [name, description] = [String(form.get("name")), String(form.get("description"))];
    const rotateDays = daysOf(rotates);
    if (current)
      update.mutate({
        ...{ project: project.slug, key: current.id },
        body: {
          name,
          description,
          rotateDays,
          ...(use === "sign" && !current.kmip && { approval: steps }),
          ...(current.exportable && !exportable && { exportable: false }),
        },
      });
    else
      create.mutate({
        project: project.slug,
        body: {
          ...{ name, kind, description, exportable },
          ...(use === "sign" && { approval: steps }),
          ...(rotateDays && { rotateDays }),
          ...(brings && { material: String(form.get("material")) }),
        },
      });
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title={current ? current.name : t("new")}
      description={current ? undefined : t("newText")}
    >
      <form onSubmit={submit} className="grid gap-4">
        {!!error && !fieldProblem(error, "material") && <Notice tone="bad">{text(error)}</Notice>}
        {!current && (
          <Field label={t("what")} hint={t(`uses.${use}.text`)}>
            <Select
              label={t("what")}
              value={use}
              onChange={(next) => setKind(kindsFor(next)[0]!)}
              options={uses
                .filter((value) => value !== "agree" || advanced)
                .map((value) => ({ value: value as KeyUse, label: t(`uses.${value}.title`) }))}
            />
          </Field>
        )}
        {!current && use === "sign" && (
          <Field label={t("signs.title")} hint={t(kind === signs.software ? "signs.softwareHint" : "signs.otherHint")}>
            <Select
              label={t("signs.title")}
              value={kind === signs.software ? "software" : "other"}
              onChange={(next: keyof typeof signs) => setKind(signs[next])}
              options={[
                { value: "software", label: t("signs.software") },
                { value: "other", label: t("signs.other") },
              ]}
            />
          </Field>
        )}
        <Field label={common("name")} hint={t("nameHint")} error={fieldProblem(error, "name")}>
          <Input
            name="name"
            defaultValue={current?.name ?? ""}
            required
            pattern="[a-z0-9][a-z0-9\-]*"
            maxLength={63}
            dir="ltr"
            spellCheck={false}
          />
        </Field>
        <Field label={t("description")} optional={common("optional")}>
          <Input name="description" defaultValue={current?.description ?? ""} maxLength={500} />
        </Field>
        {!current?.kmip && (
          <Field label={t("rotation")} hint={t("rotationHint")}>
            <Select
              label={t("rotation")}
              value={rotates}
              onChange={setRotates}
              options={rotationTimes(current?.rotateDays ?? null)}
            />
          </Field>
        )}
        {use === "sign" && !current?.kmip && (
          <>
            <Toggle
              label={t("approval")}
              hint={t("approvalHint")}
              checked={steps.length > 0}
              onCheckedChange={(on) => {
                setSteps(on ? [{ approvers: [], needed: 1 }] : []);
                if (on) setExportable(false);
              }}
            />
            {steps.length > 0 && <Steps steps={steps} onChange={setSteps} />}
          </>
        )}
        {!current && (
          <Advanced>
            <Field label={t("algorithm")} hint={t(hasPublic ? "publicHint" : "secretHint")}>
              <Select
                label={t("algorithm")}
                value={kind}
                onChange={setKind}
                options={kindsFor(use).map((value) => ({
                  value,
                  label: <bdi>{keyFacts(value).title}</bdi>,
                }))}
              />
            </Field>
            <Toggle label={t("bring")} hint={t("bringHint")} checked={brings} onCheckedChange={setBrings} />
            {brings && (
              <Field
                label={t("material")}
                hint={t(hasPublic ? "pemHint" : "rawHint")}
                error={fieldProblem(error, "material")}
              >
                <Textarea name="material" required rows={5} dir="ltr" spellCheck={false} autoComplete="off" />
              </Field>
            )}
          </Advanced>
        )}
        {(!current || current.exportable) && (
          <Advanced used={!!current}>
            <Toggle
              label={t("exportable")}
              hint={t(current ? "exportableOnce" : "exportableHint")}
              checked={exportable}
              disabled={steps.length > 0}
              onCheckedChange={setExportable}
            />
          </Advanced>
        )}
        {!current && <MoreOptions what={t("moreOptions")} />}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {current ? common("save") : t("make")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

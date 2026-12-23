"use client";
import type { Answer, contract } from "@hirz/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type Principal, usePrincipals } from "@/components/people/principals";
import { Button, IconButton } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Advanced } from "@/lib/advanced";

export type Step = Answer<typeof contract.policies.list>["items"][number]["steps"][number];

/** Who has to say yes, one after the other. */
export function Steps({ steps, onChange }: { steps: Step[]; onChange: (steps: Step[]) => void }) {
  const t = useTranslations("policies");
  const choices = usePrincipals(["user", "group"]);
  return (
    <div className="grid gap-3">
      {steps.map((step, index) => (
        <StepFields
          // biome-ignore lint/suspicious/noArrayIndexKey: a step is its place in the order
          key={index}
          number={index + 1}
          step={step}
          choices={choices}
          onChange={(next) => onChange(steps.map((one, i) => (i === index ? { ...one, ...next } : one)))}
          {...(steps.length > 1 && { onRemove: () => onChange(steps.filter((_, i) => i !== index)) })}
        />
      ))}
      <Advanced used={steps.length > 1}>
        <Button
          size="sm"
          className="justify-self-start"
          icon={<Plus className="size-4" />}
          onClick={() => onChange([...steps, { approvers: [], needed: 1 }])}
        >
          {t("addStep")}
        </Button>
      </Advanced>
    </div>
  );
}

function StepFields({
  number,
  step,
  choices,
  onChange,
  onRemove,
}: {
  number: number;
  step: Step;
  choices: ReturnType<typeof usePrincipals>;
  onChange: (next: Partial<Step>) => void;
  onRemove?: () => void;
}) {
  const t = useTranslations("policies");
  const has = (p: Principal) => step.approvers.some((a) => a.kind === p.kind && a.id === p.id);
  const free = choices.filter((c) => !has(c));
  return (
    <fieldset className="grid gap-3 rounded-lg border border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{t("step", { number })}</span>
        {onRemove && (
          <IconButton label={t("removeStep", { number })} icon={<Trash2 className="size-4" />} onClick={onRemove} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {step.approvers.map((a) => (
          <button
            key={`${a.kind}/${a.id}`}
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-sunken px-2 text-[13px] hover:bg-hover"
            aria-label={t("removeApprover", { name: choices.find((c) => c.id === a.id)?.name ?? a.id })}
            onClick={() => onChange({ approvers: step.approvers.filter((other) => other !== a) })}
          >
            {choices.find((c) => c.kind === a.kind && c.id === a.id)?.name ?? a.id} ×
          </button>
        ))}
        {!step.approvers.length && <span className="text-[13px] text-muted">{t("administrators")}</span>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("addApprover")}>
          <Select
            label={t("addApprover")}
            placeholder={t("choose")}
            value={null}
            onChange={(key: string) => {
              const [kind = "user", id = ""] = key.split("/");
              onChange({ approvers: [...step.approvers, { kind: kind as "user" | "group", id }] });
            }}
            options={free.map((c) => ({ value: `${c.kind}/${c.id}`, label: c.name, hint: c.hint }))}
          />
        </Field>
        <Field label={t("needed")}>
          <Input
            type="number"
            min={1}
            max={20}
            value={step.needed}
            onValueChange={(value) => onChange({ needed: Math.max(1, Number(value) || 1) })}
            dir="ltr"
          />
        </Field>
      </div>
    </fieldset>
  );
}

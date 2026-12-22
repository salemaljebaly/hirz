"use client";
import { useTranslations } from "next-intl";
import { Field, Toggle } from "@/components/ui/field";
import { Select } from "@/components/ui/select";

export type Rights = { values: boolean; changes: boolean; days: number };
export const usualRights: Rights = { values: false, changes: true, days: 30 };

/** What a person lets an agent do. The careful choice is the one that is already made. */
export function RightsFields({ value, onChange }: { value: Rights; onChange: (value: Rights) => void }) {
  const t = useTranslations("agents");
  return (
    <div className="grid gap-4">
      <Toggle
        label={t("allowChanges")}
        hint={t("allowChangesText")}
        checked={value.changes}
        onCheckedChange={(changes) => onChange({ ...value, changes })}
      />
      <Toggle
        label={t("allowValues")}
        hint={t("allowValuesText")}
        checked={value.values}
        onCheckedChange={(values) => onChange({ ...value, values })}
      />
      <Field label={t("lasts")}>
        <Select
          label={t("lasts")}
          value={String(value.days)}
          onChange={(days) => onChange({ ...value, days: Number(days) })}
          options={[1, 7, 30, 90, 365].map((days) => ({ value: String(days), label: t("days", { days }) }))}
        />
      </Field>
    </div>
  );
}

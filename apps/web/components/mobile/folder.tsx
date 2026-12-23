"use client";
import { useTranslations } from "next-intl";
import { Field, Input } from "@/components/ui/field";

/** One app is one folder. Most projects have one app and never touch this. */
export function FolderField({ path, error }: { path: string; error?: string | undefined }) {
  const t = useTranslations("mobile");
  return (
    <Field label={t("folder")} hint={t("folderHint")} error={error}>
      <Input name="path" required defaultValue={path} dir="ltr" spellCheck={false} className="font-mono" />
    </Field>
  );
}

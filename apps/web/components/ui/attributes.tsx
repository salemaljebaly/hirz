"use client";
import { useTranslations } from "next-intl";
import { Field, Textarea } from "./field";

/** `team = red` on each line. */
export const readAttributes = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]),
  );

export function AttributesField({ value, name = "attributes" }: { value?: Record<string, string>; name?: string }) {
  const t = useTranslations("attributes");
  const common = useTranslations("common");
  return (
    <Field label={t("title")} hint={t("hint")} optional={common("optional")}>
      <Textarea
        name={name}
        defaultValue={Object.entries(value ?? {})
          .map(([key, text]) => `${key} = ${text}`)
          .join("\n")}
        placeholder="team = red"
        dir="ltr"
        spellCheck={false}
        className="font-mono text-[13px]"
      />
    </Field>
  );
}

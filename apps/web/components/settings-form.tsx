"use client";
import { ApiError } from "@hirz/contracts";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import type { z } from "zod";
import { useAdvanced } from "@/lib/advanced";
import { type Draft, fieldsOf, type SettingsField, toDraft, toSettings, wordsFor } from "@/lib/settings-fields";
import { GivenField } from "./source-field";
import { Field, Input, Textarea, Toggle } from "./ui/field";
import { Select } from "./ui/select";

type Problem = { field: string; problem: string };
/** Why each field was refused. The server says it in English; other languages get a plain sentence. */
function useProblems(error: unknown) {
  const t = useTranslations("fields");
  const locale = useLocale();
  if (!(error instanceof ApiError)) return () => undefined;
  const { problems = [], fields = [] } = error.details as { problems?: Problem[]; fields?: string[] };
  return (name: string) => {
    if (fields.includes(name)) return t("again");
    const found = problems.find((p) => p.field.split(".")[1] === name);
    return found && (locale === "en" ? found.problem : t("notValid"));
  };
}

/** The state of a form that is made from a schema. */
export function useSettingsForm(type: z.ZodType, settings?: Record<string, unknown>) {
  const fields = useMemo(() => fieldsOf(type), [type]);
  const [draft, setDraft] = useState<Draft>(() => toDraft(fields, settings));
  return { fields, draft, setDraft, read: () => toSettings(fields, draft) };
}

export function SettingsFields({
  form: { fields, draft, setDraft },
  of,
  kept = false,
  error,
  pick,
  typed = false,
}: {
  form: ReturnType<typeof useSettingsForm>;
  /** What the settings are for. A word that means something else there has its own label. */
  of: string;
  /** Secrets are stored already, so they may stay empty. */
  kept?: boolean;
  error?: unknown;
  /** Whoever sends the form makes secrets of values that are typed into it. */
  typed?: boolean;
  /** Draws a field whose values the other service can list. */
  pick?: (given: {
    field: string;
    label: string;
    value: string;
    required: boolean;
    many: boolean;
    set: (next: string) => void;
  }) => ReactNode;
}) {
  const t = useTranslations("fields");
  const common = useTranslations("common");
  const [advanced] = useAdvanced();
  const problemOf = useProblems(error);
  const words = (field: SettingsField, area: "labels" | "hints") => {
    // The closest words win: those for this kind, for all kinds of its sort, for everything.
    const found = wordsFor(of, field.name).find((key) => t.has(`${area}.${key}` as "labels.url"));
    return found && t(`${area}.${found}` as "labels.url");
  };
  const inUse = (field: SettingsField) => {
    const usual = toDraft([field])[field.name];
    return draft[field.name] !== usual;
  };
  return fields
    .filter((field) => field.main || advanced || inUse(field))
    .map((field) => {
      const { name, kind, secret, needed } = field;
      const label = words(field, "labels") ?? name;
      const hint = secret && kept ? t("kept") : words(field, "hints");
      const value = draft[name] ?? "";
      const set = (next: string | boolean) => setDraft((now) => ({ ...now, [name]: next }));
      if (kind === "toggle")
        return <Toggle key={name} label={label} hint={hint} checked={value === true} onCheckedChange={set} />;
      const text = String(value);
      const required = needed && !(secret && kept);
      if (kind === "source")
        return (
          <GivenField
            key={name}
            {...{ label, hint, required, error: problemOf(name) }}
            value={text ? JSON.parse(text) : undefined}
            onChange={(next) => set(next === undefined ? "" : JSON.stringify(next))}
            also={field.free ? "plain" : typed ? "fresh" : undefined}
            lines={/key$/i.test(name)}
          />
        );
      const many = kind !== "text" && kind !== "number";
      return (
        <Field
          key={name}
          label={label}
          hint={hint}
          error={problemOf(name)}
          {...(!required && kind !== "choice" && { optional: common("optional") })}
        >
          {field.picked && pick ? (
            pick({ field: name, label, value: text, required, many: kind === "list", set })
          ) : kind === "choice" ? (
            <Select
              label={label}
              value={text}
              onChange={set}
              options={field.choices.map((choice) => {
                // A short word such as "one" means something else in each field.
                const words = [`${name}_${choice}`, choice].map((key) => `choices.${key}` as "choices.never");
                const known = words.find((key) => t.has(key));
                return { value: choice, label: known ? t(known) : choice };
              })}
            />
          ) : many ? (
            <Textarea
              value={text}
              onChange={(event) => set(event.target.value)}
              required={required}
              dir="ltr"
              spellCheck={false}
              rows={kind === "lines" || kind === "certificates" ? 5 : 3}
              className="font-mono text-[13px]"
            />
          ) : (
            <Input
              value={text}
              onValueChange={(next) => set(String(next))}
              required={required}
              type={secret ? "password" : kind === "number" ? "number" : "text"}
              autoComplete={secret ? "new-password" : "off"}
              spellCheck={false}
              dir="ltr"
            />
          )}
        </Field>
      );
    });
}

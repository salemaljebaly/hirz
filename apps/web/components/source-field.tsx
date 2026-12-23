"use client";
import { contract, dynamicKinds, type Source } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Picker } from "@/components/ui/picker";
import { Select } from "@/components/ui/select";
import { useAdvanced } from "@/lib/advanced";
import { useApi, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useProject } from "@/lib/project";

/** A secret by its name, a name that is no secret, or a new value that becomes a secret when the form is sent. */
export type Given = Source | string | { typed: string };
const [dynamic, plain, fresh] = ["~dynamic", "~plain", "~fresh"];
const textOf = (source: Source | undefined) =>
  !source
    ? ""
    : "secret" in source
      ? `${source.path === "/" ? "" : `${source.path}/`}${source.secret}`
      : `${source.dynamic}.${source.part}`;
/** `/billing/KEY` is the secret KEY in the folder /billing. */
function sourceOf(from: string, text: string): Source | undefined {
  if (!text) return;
  if (from === dynamic) {
    const at = text.lastIndexOf(".");
    return { dynamic: text.slice(0, at), part: text.slice(at + 1) };
  }
  const at = text.lastIndexOf("/");
  return { environment: from, path: at > 0 ? text.slice(0, at) : "/", secret: text.slice(at + 1) };
}

const fromOf = (value: Given) =>
  typeof value === "string"
    ? plain
    : "typed" in value
      ? fresh
      : "dynamic" in value
        ? dynamic
        : (value.environment as string);

type Props<T> = {
  label: string;
  value: T | undefined;
  onChange: (source: T | undefined) => void;
  required?: boolean;
  hint?: string | undefined;
  error?: string | undefined;
};
/** Which secret, chosen by its name. The value stays where it is. */
export const SourceField = (props: Props<Source>) => <GivenField {...(props as unknown as Props<Given>)} />;

/** The same, where a name may be typed as it is, or a new secret is made of what is typed. */
export function GivenField({
  label,
  value,
  onChange,
  required,
  also,
  lines = false,
  hint,
  error,
}: Props<Given> & {
  also?: "plain" | "fresh" | undefined;
  /** What is typed may have several lines, such as a key. */
  lines?: boolean;
}) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [advanced] = useAdvanced();
  const [from, setFrom] = useState(value ? fromOf(value) : also ? `~${also}` : (project.environments[0]?.slug ?? ""));
  const [opened, setOpened] = useState(false);
  const place = { project: project.slug };
  const isDynamic = from === dynamic;
  const secrets = useApi(
    contract.secrets.list,
    { ...place, query: { environment: from, path: "/", recursive: "true" } },
    { enabled: opened && !from.startsWith("~") },
  );
  const leases = useApi(contract.dynamic.list, place, { enabled: project.can("dynamic.read") });
  const names = isDynamic
    ? (leases.data?.items ?? []).flatMap(({ name, kind }) => dynamicKinds[kind].fields.map((part) => `${name}.${part}`))
    : (secrets.data?.items ?? []).map(({ path, name }) => textOf({ environment: from, path, secret: name }));
  const environments = project.environments.map((one) => ({ value: one.slug, label: one.name }));
  const typed = typeof value === "string" ? value : value && "typed" in value ? value.typed : "";
  const type = (next: string) => onChange(next ? (from === plain ? next : { typed: next }) : undefined);
  const own = { value: typed, required: !!required, dir: "ltr", spellCheck: false } as const;
  const words = { hint: from === fresh ? t("freshHint") : hint, error };
  // Hardly anybody keeps a plain name in a secret, so in easy mode nobody is asked.
  const single = from === plain && !advanced;
  return (
    <div className={cn("grid gap-4", !single && "sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]")}>
      <Field label={label} {...words} {...(!required && { optional: common("optional") })}>
        {from === fresh && lines ? (
          <Textarea
            {...own}
            onChange={(event) => type(event.target.value)}
            rows={4}
            className="font-mono text-[13px]"
          />
        ) : from === fresh || from === plain ? (
          <Input
            {...own}
            onValueChange={(next) => type(String(next))}
            type={from === fresh ? "password" : "text"}
            autoComplete={from === fresh ? "new-password" : "off"}
          />
        ) : (
          <Picker
            key={from}
            label={label}
            value={textOf(value as Source | undefined)}
            onChange={(next) => onChange(sourceOf(from, next))}
            required={!!required}
            choices={names.map((name) => ({ value: name, label: name }))}
            loading={opened && !isDynamic && secrets.isPending}
            problem={secrets.error ? text(secrets.error) : undefined}
            onOpen={() => setOpened(true)}
          />
        )}
      </Field>
      {!single && (
        <Field label={t("sourceFrom")}>
          <Select
            label={t("sourceFrom")}
            value={from}
            onChange={(next) => {
              setFrom(next);
              onChange(undefined);
            }}
            options={[
              ...(also ? [{ value: `~${also}`, label: t(also) }] : []),
              ...environments,
              ...(leases.data?.items.length || isDynamic ? [{ value: dynamic, label: t("dynamic") }] : []),
            ]}
          />
        </Field>
      )}
    </div>
  );
}

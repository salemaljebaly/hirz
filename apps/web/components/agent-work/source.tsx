"use client";
import { contract, dynamicKinds, type Source } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field } from "@/components/ui/field";
import { Picker } from "@/components/ui/picker";
import { Select } from "@/components/ui/select";
import { useApi, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

const dynamic = "~dynamic";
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

/** Which secret, chosen by its name. The value stays where it is. */
export function SourceField({
  label,
  value,
  onChange,
  required,
}: {
  label: string;
  value: Source | undefined;
  onChange: (source: Source | undefined) => void;
  required?: boolean;
}) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [from, setFrom] = useState(
    value ? ("dynamic" in value ? dynamic : value.environment) : (project.environments[0]?.slug ?? ""),
  );
  const [opened, setOpened] = useState(false);
  const place = { project: project.slug };
  const isDynamic = from === dynamic;
  const secrets = useApi(
    contract.secrets.list,
    { ...place, query: { environment: from, path: "/", recursive: "true" } },
    { enabled: opened && !isDynamic },
  );
  const leases = useApi(contract.dynamic.list, place, { enabled: project.can("dynamic.read") });
  const names = isDynamic
    ? (leases.data?.items ?? []).flatMap(({ name, kind }) => dynamicKinds[kind].fields.map((part) => `${name}.${part}`))
    : (secrets.data?.items ?? []).map(({ path, name }) => textOf({ environment: from, path, secret: name }));
  const environments = project.environments.map((one) => ({ value: one.slug, label: one.name }));
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Field label={label} {...(!required && { optional: common("optional") })}>
        <Picker
          key={from}
          label={label}
          value={textOf(value)}
          onChange={(next) => onChange(sourceOf(from, next))}
          required={!!required}
          choices={names.map((name) => ({ value: name, label: name }))}
          loading={opened && !isDynamic && secrets.isPending}
          problem={secrets.error ? text(secrets.error) : undefined}
          onOpen={() => setOpened(true)}
        />
      </Field>
      <Field label={t("sourceFrom")}>
        <Select
          label={t("sourceFrom")}
          value={from}
          onChange={(next) => {
            setFrom(next);
            onChange(undefined);
          }}
          options={[
            ...environments,
            ...(leases.data?.items.length || isDynamic ? [{ value: dynamic, label: t("dynamic") }] : []),
          ]}
        />
      </Field>
    </div>
  );
}

"use client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, Input } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { useProject } from "@/lib/project";

/** An environment and a folder in it. */
export function usePlace(first: "first" | "last" = "last") {
  const { environments } = useProject();
  const [environment, setEnvironment] = useState(environments.at(first === "last" ? -1 : 0)?.slug ?? "");
  const [path, setPath] = useState("/");
  return { environment, path, setEnvironment, setPath };
}
export function PlaceFields({ place, hint }: { place: ReturnType<typeof usePlace>; hint?: string }) {
  const t = useTranslations("services");
  const { environments } = useProject();
  return (
    <>
      <Field label={t("environment")}>
        <Select
          label={t("environment")}
          value={place.environment}
          onChange={place.setEnvironment}
          options={environments.map((one) => ({ value: one.slug, label: one.name }))}
        />
      </Field>
      <Field label={t("folder")} hint={hint}>
        <Input
          value={place.path}
          onValueChange={(next) => place.setPath(String(next))}
          onBlur={() => place.setPath((now) => now.trim() || "/")}
          dir="ltr"
          spellCheck={false}
        />
      </Field>
    </>
  );
}
/** `prod:/billing`, the way the CLI and the logs write it. */
export const Place = ({ of: { environment, path } }: { of: { environment: string; path: string } }) => (
  <bdi className="font-mono">{`${environment}${path === "/" ? "" : `:${path}`}`}</bdi>
);

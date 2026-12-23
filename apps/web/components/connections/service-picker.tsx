"use client";
import { type CallArguments, contract } from "@hirz/contracts";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { IconButton } from "@/components/ui/button";
import { Picker } from "@/components/ui/picker";
import { useApi, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

const routes = {
  sync: contract.syncs.choices,
  rotation: contract.rotations.choices,
  dynamic: contract.dynamic.choices,
  certificate: contract.authorities.choices,
  delivery: contract.certificateDeliveries.choices,
};

/** A field whose values the other service lists. They may depend on what is filled in already, such as the owner of a repository. */
export function ServicePicker({
  of,
  kind,
  connection,
  given,
  field,
  many,
  value,
  onChange,
  ...rest
}: {
  of: keyof typeof routes;
  kind: string;
  connection: string;
  /** What the form holds now. */
  given: () => Record<string, unknown>;
  field: string;
  /** Several values, one in each line. */
  many: boolean;
  label: string;
  value: string;
  required: boolean;
  onChange: (value: string) => void;
}) {
  const project = useProject();
  const text = useErrorText();
  const common = useTranslations("common");
  const [asked, setAsked] = useState<Record<string, unknown>>();
  const body = { kind, field, [of === "sync" ? "target" : "settings"]: asked ?? {} };
  const { data, error, isFetching } = useApi(
    routes[of] as typeof contract.syncs.choices,
    { project: project.slug, connection, body } as unknown as CallArguments<typeof contract.syncs.choices>[0],
    { enabled: !!asked },
  );
  const list = many ? value.split("\n").filter(Boolean) : [];
  const picker = (
    <Picker
      {...rest}
      {...(many && {
        // What was chosen goes to the list, and the field is free for the next one.
        key: value,
        required: rest.required && !list.length,
      })}
      value={many ? "" : value}
      onChange={many ? (next) => next && onChange([...new Set([...list, next])].join("\n")) : onChange}
      choices={(data?.items ?? []).filter((one) => !list.includes(one.value))}
      loading={isFetching && !data}
      problem={error ? text(error) : undefined}
      onOpen={() => {
        const { [field]: _, ...others } = given();
        setAsked(others);
      }}
    />
  );
  if (!many) return picker;
  return (
    <div className="grid gap-1.5">
      {list.length > 0 && (
        <ul className="grid gap-1">
          {list.map((one) => (
            <li key={one} className="flex items-center gap-2 rounded-lg bg-sunken ps-3">
              <span dir="ltr" className="min-w-0 grow truncate font-mono text-[13px]">
                {data?.items.find((choice) => choice.value === one)?.label ?? one}
              </span>
              <IconButton
                label={common("removeOne", { name: one })}
                icon={<X className="size-3.5" />}
                onClick={() => onChange(list.filter((other) => other !== one).join("\n"))}
              />
            </li>
          ))}
        </ul>
      )}
      {picker}
    </div>
  );
}

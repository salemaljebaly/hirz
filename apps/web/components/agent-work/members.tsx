"use client";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type Principal, PrincipalSelect, type usePrincipals } from "@/components/people/principals";
import { IconButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";

/** A few people, groups or machines, one after the other. */
export function MemberFields({
  label,
  hint,
  choices,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  choices: ReturnType<typeof usePrincipals>;
  value: Principal[];
  onChange: (value: Principal[]) => void;
}) {
  const common = useTranslations("common");
  const keyOf = ({ kind, id }: Principal) => `${kind}/${id}`;
  const chosen = new Set(value.map(keyOf));
  const nameOf = (one: Principal) => choices.find((choice) => keyOf(choice) === keyOf(one))?.name ?? one.id;
  return (
    <Field label={label} hint={hint} optional={common("optional")}>
      {value.length > 0 && (
        <ul className="grid gap-1">
          {value.map((one) => (
            <li key={keyOf(one)} className="flex items-center gap-2 rounded-lg bg-sunken ps-3">
              <span className="min-w-0 grow truncate">{nameOf(one)}</span>
              <IconButton
                label={common("removeOne", { name: nameOf(one) })}
                icon={<X className="size-3.5" />}
                onClick={() => onChange(value.filter((other) => keyOf(other) !== keyOf(one)))}
              />
            </li>
          ))}
        </ul>
      )}
      <PrincipalSelect
        label={label}
        choices={choices.filter((choice) => !chosen.has(keyOf(choice)))}
        value={null}
        onChange={(next) => onChange([...value, next])}
      />
    </Field>
  );
}

"use client";
import type { Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/field";
import { Badge, type Tone } from "@/components/ui/parts";

export type Authority = Answer<typeof contract.authorities.list>["items"][number];
export type Profile = Answer<typeof contract.certificateProfiles.list>["items"][number];
export type Certificate = Answer<typeof contract.certificates.list>["items"][number];
export type Usage = Profile["usages"][number];

/** One entry in each line, or several with a comma between them. */
export const linesOf = (value: FormDataEntryValue | null) =>
  String(value ?? "")
    .split(/[\s,،]+/)
    .filter(Boolean);
/** A name for a file, from whatever a certificate is called. */
export const fileOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/^\*/, "wildcard")
    .replace(/[^a-z0-9.-]+/g, "-") || "certificate";

const tones: Record<Certificate["state"], Tone> = {
  good: "good",
  ending: "warn",
  ended: "bad",
  revoked: "bad",
  ordering: "info",
  failed: "bad",
};
export function StateBadge({ of: { state, nextTryAt, problem } }: { of: Certificate }) {
  const t = useTranslations("certificates");
  // One that is renewed by itself is no reason to worry, unless that does not work.
  const calm = state === "ending" && nextTryAt && !problem;
  return (
    <Badge tone={problem ? "warn" : calm ? "good" : tones[state]}>
      {t(problem && state !== "failed" ? "states.problem" : calm ? "states.good" : `states.${state}`)}
    </Badge>
  );
}

/** Several choices out of a few, where at least one has to stay. */
export function Choices<T extends string>({
  legend,
  all,
  value,
  onChange,
  label,
}: {
  legend: string;
  all: readonly T[];
  value: T[];
  onChange: (value: T[]) => void;
  label: (one: T) => ReactNode;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-[13px] font-medium">{legend}</legend>
      {all.map((one) => (
        <Checkbox
          key={one}
          label={label(one)}
          checked={value.includes(one)}
          disabled={value.length === 1 && value[0] === one}
          onCheckedChange={(on) => onChange(on ? [...value, one] : value.filter((other) => other !== one))}
        />
      ))}
    </fieldset>
  );
}

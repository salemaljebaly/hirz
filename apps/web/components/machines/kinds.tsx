"use client";
import { type MachineKind, machineKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Select } from "@/components/ui/select";

export function useKindName() {
  const t = useTranslations("machines.kinds");
  return (kind: MachineKind) => t(kind);
}
/** What a machine can be, most common first. */
const order: MachineKind[] = ["universal", "oidc", "kubernetes", "aws", "gcp", "azure"];
const sorted = [...order, ...machineKinds.filter((kind) => !order.includes(kind))];

export function KindSelect({
  value,
  onChange,
  without = [],
}: {
  value: MachineKind;
  onChange: (kind: MachineKind) => void;
  without?: MachineKind[];
}) {
  const t = useTranslations("machines");
  const kindName = useKindName();
  return (
    <Select
      label={t("kind")}
      value={value}
      onChange={onChange}
      options={sorted.filter((kind) => !without.includes(kind)).map((kind) => ({ value: kind, label: kindName(kind) }))}
    />
  );
}

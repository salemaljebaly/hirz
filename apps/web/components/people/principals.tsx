"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Select } from "@/components/ui/select";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";

export type Principal = { kind: "user" | "machine" | "group"; id: string };
type Choice = Principal & { name: string; hint: string };

/** Everybody and everything that can be given something, as far as the person may see it. */
export function usePrincipals(kinds: readonly Principal["kind"][]) {
  const t = useTranslations("access.kinds");
  const { can } = useSession();
  const on = (kind: Principal["kind"], action: Parameters<typeof can>[0]) => ({
    enabled: kinds.includes(kind) && can(action),
  });
  const { data: members } = useApi(
    contract.organizations.members,
    { query: { limit: 200 } },
    on("user", "members.read"),
  );
  const { data: groups } = useApi(contract.groups.list, {}, on("group", "groups.read"));
  const { data: machines } = useApi(contract.machines.list, { query: { limit: 200 } }, on("machine", "machines.read"));
  const all: Choice[] = [
    ...(groups?.items ?? []).map((g) => ({ kind: "group" as const, id: g.id, name: g.name, hint: t("group") })),
    ...(members?.items ?? []).map((m) => ({ kind: "user" as const, id: m.userId, name: m.name, hint: m.email })),
    ...(machines?.items ?? []).map((m) => ({ kind: "machine" as const, id: m.id, name: m.name, hint: t("machine") })),
  ];
  return all;
}

export function PrincipalSelect({
  choices,
  value,
  onChange,
  label,
}: {
  choices: Choice[];
  value: Principal | null;
  onChange: (value: Principal) => void;
  label: string;
}) {
  const t = useTranslations("access");
  return (
    <Select
      label={label}
      placeholder={t("choose")}
      value={value && `${value.kind}/${value.id}`}
      onChange={(key) => {
        const at = key.indexOf("/");
        onChange({ kind: key.slice(0, at) as Principal["kind"], id: key.slice(at + 1) });
      }}
      options={choices.map((c) => ({ value: `${c.kind}/${c.id}`, label: c.name, hint: c.hint }))}
    />
  );
}

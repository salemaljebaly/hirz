"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button, IconButton } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useApi } from "@/lib/api";
import { useActionName } from "@/lib/words";

export type Rule = Answer<typeof contract.organizations.roles>["items"][number]["rules"][number];
const list = (text: string) =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** Allows and denies, each with where it applies. A deny always wins. */
export function RulesEditor({
  scope,
  rules,
  onChange,
}: {
  scope: "organization" | "project";
  rules: Rule[];
  onChange: (rules: Rule[]) => void;
}) {
  const t = useTranslations("roles");
  const actionName = useActionName();
  const { data } = useApi(contract.organizations.actions);
  if (!data) return <Skeleton className="h-40" />;
  const actions = Object.keys(data[scope]);
  const set = (index: number, next: Partial<Rule>) =>
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...next } : rule)));
  return (
    <div className="grid gap-3">
      {rules.map((rule, index) => {
        const placed = rule.actions.some((a) => data.placed.includes(a));
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rules have no identity but their place
          <fieldset key={index} className="grid gap-3 rounded-lg border border-line p-4">
            <div className="flex items-center justify-between gap-2">
              <Select
                label={t("effect")}
                className="w-36"
                value={rule.effect}
                onChange={(effect) => set(index, { effect })}
                options={[
                  { value: "allow", label: t("allow") },
                  { value: "deny", label: t("deny") },
                ]}
              />
              <IconButton
                label={t("removeRule")}
                icon={<Trash2 className="size-4" />}
                onClick={() => onChange(rules.filter((_, i) => i !== index))}
              />
            </div>
            <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {actions.map((action) => (
                <Checkbox
                  key={action}
                  label={actionName(action)}
                  checked={rule.actions.includes(action)}
                  onCheckedChange={(on) =>
                    set(index, {
                      actions: on ? [...rule.actions, action] : rule.actions.filter((a) => a !== action),
                    })
                  }
                />
              ))}
            </div>
            {placed && (
              <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
                {(["environments", "paths", "names", "tags"] as const).map((key) => (
                  <Field key={key} label={t(`only.${key}`)}>
                    <Input
                      defaultValue={rule[key]?.join(", ") ?? ""}
                      onBlur={(event) => {
                        const values = list(event.target.value);
                        const { [key]: _, ...rest } = rule;
                        onChange(
                          rules.map((r, i) =>
                            i === index ? ((values.length ? { ...rest, [key]: values } : rest) as Rule) : r,
                          ),
                        );
                      }}
                      placeholder={
                        {
                          environments: "dev, staging",
                          paths: "/api/**",
                          names: "DB_*",
                          tags: "public",
                        }[key]
                      }
                      dir="ltr"
                      className="font-mono text-[13px]"
                    />
                  </Field>
                ))}
              </div>
            )}
          </fieldset>
        );
      })}
      <Button
        size="sm"
        className="justify-self-start"
        icon={<Plus className="size-4" />}
        onClick={() => onChange([...rules, { effect: "allow", actions: [] }])}
      >
        {t("addRule")}
      </Button>
    </div>
  );
}

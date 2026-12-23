"use client";
import { type Answer, type contract, type SyncKind, syncKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { ServicePicker } from "@/components/connections/service-picker";
import { SettingsFields, type useSettingsForm } from "@/components/settings-form";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Advanced } from "@/lib/advanced";

export type Sync = Answer<typeof contract.syncs.list>["items"][number];
export type Options = Sync["options"];
export const usualOptions: Options = { prefix: "", suffix: "", deletes: "ours", repair: true, auto: true };

/** Where secrets go at the other service. */
export function TargetFields({
  kind,
  connection,
  form,
  error,
}: {
  kind: SyncKind;
  connection: string;
  form: ReturnType<typeof useSettingsForm>;
  error: unknown;
}) {
  return (
    <SettingsFields
      form={form}
      of={`sync_${kind}`}
      error={error}
      pick={({ set, ...rest }) => (
        <ServicePicker
          key={connection}
          of="sync"
          {...{ kind, connection }}
          given={form.read}
          onChange={set}
          {...rest}
        />
      )}
    />
  );
}

/** What most people never change: names over there, what is deleted, and when it runs. */
export function OptionFields({
  kind,
  value,
  onChange,
}: {
  kind: SyncKind;
  value: Options;
  onChange: (value: Options) => void;
}) {
  const t = useTranslations("syncs.options");
  const used = JSON.stringify(value) !== JSON.stringify({ ...value, ...usualOptions });
  const stays = "stays" in syncKinds[kind];
  return (
    <Advanced used={used}>
      <div className="grid gap-4 rounded-xl border border-line p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {(["prefix", "suffix"] as const).map((name) => (
            <Field key={name} label={t(name)} hint={t(`${name}Hint`)}>
              <Input
                value={value[name]}
                onValueChange={(next) => onChange({ ...value, [name]: next })}
                pattern="\S*"
                maxLength={100}
                dir="ltr"
                spellCheck={false}
              />
            </Field>
          ))}
        </div>
        {!stays && (
          <Field label={t("deletes")} hint={t(`deletesHints.${value.deletes}`)}>
            <Select
              label={t("deletes")}
              value={value.deletes}
              onChange={(deletes) => onChange({ ...value, deletes })}
              options={(["ours", "all", "never"] as const).map((one) => ({ value: one, label: t(`delete.${one}`) }))}
            />
          </Field>
        )}
        <Toggle
          label={t("auto")}
          hint={t("autoHint")}
          checked={value.auto}
          onCheckedChange={(auto) => onChange({ ...value, auto })}
        />
        <Toggle
          label={t("repair")}
          hint={t("repairHint")}
          checked={value.repair}
          onCheckedChange={(repair) => onChange({ ...value, repair })}
        />
      </div>
    </Advanced>
  );
}

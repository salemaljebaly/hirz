"use client";
import { type Answer, contract, type MachineKind, machineSettings } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { KindSelect, useKindName } from "./kinds";

type Machine = Answer<typeof contract.machines.get>;
type Method = Machine["signIn"][number];
const own = "-";

/** How a machine proves who it is: what it is asked for, and how long the token it gets works. */
export function MethodDialog({
  machine,
  method,
  onClose,
}: {
  machine: Machine;
  method: Method | null;
  onClose: () => void;
}) {
  const t = useTranslations("machines");
  const kindName = useKindName();
  const taken = machine.signIn.map((m) => m.kind);
  const [kind, setKind] = useState<MachineKind>(
    method?.kind ?? (["universal", "oidc", "kubernetes"] as const).find((k) => !taken.includes(k)) ?? "aws",
  );
  return (
    <Dialog open wide onClose={onClose} title={method ? kindName(kind) : t("addMethod")} description={t("methodText")}>
      <div className="grid gap-4">
        {!method && (
          <Field label={t("kind")}>
            <KindSelect value={kind} onChange={setKind} without={[...taken, "token"]} />
          </Field>
        )}
        <p className="text-muted">{t(`kindHints.${kind}`)}</p>
        <MethodForm key={kind} machine={machine} method={method} kind={kind} onClose={onClose} />
      </div>
    </Dialog>
  );
}

function MethodForm({
  machine,
  method,
  kind,
  onClose,
}: {
  machine: Machine;
  method: Method | null;
  kind: MachineKind;
  onClose: () => void;
}) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const text = useErrorText();
  const form = useSettingsForm(machineSettings[kind], method?.settings);
  const [template, setTemplate] = useState(method?.template?.id ?? own);
  const { data: templates } = useApi(contract.machineTemplates.list);
  const shared = templates?.items.filter((item) => item.kind === kind) ?? [];
  const save = useChange(contract.machines.setMethod, { onDone: onClose, quiet: true });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    save.mutate({
      machine: machine.id,
      kind,
      body: {
        template: template === own ? null : template,
        settings: template === own ? form.read() : {},
        networks: given.networks === undefined ? method?.networks : given.networks.split(/[\s,]+/).filter(Boolean),
        tokenSeconds: given.minutes ? Number(given.minutes) * 60 : method?.tokenSeconds,
        tokenMaxUses: given.uses === undefined ? method?.tokenMaxUses : Number(given.uses) || null,
      },
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!save.error && <Notice tone="bad">{text(save.error)}</Notice>}
      {shared.length > 0 && (
        <Field label={t("template")} hint={t("templateHint")}>
          <Select
            label={t("template")}
            value={template}
            onChange={setTemplate}
            options={[
              { value: own, label: t("ownSettings") },
              ...shared.map((item) => ({ value: item.id, label: item.name })),
            ]}
          />
        </Field>
      )}
      {template === own && <SettingsFields form={form} of={kind} kept={!!method?.hasSecret} error={save.error} />}
      <Advanced used={!!method?.networks.length || !!method?.tokenMaxUses}>
        <Field label={t("networks")} hint={t("networksHint")} optional={common("optional")}>
          <Textarea
            name="networks"
            defaultValue={method?.networks.join("\n")}
            placeholder="203.0.113.0/24"
            dir="ltr"
            className="font-mono text-[13px]"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("minutes")} hint={t("minutesHint")}>
            <Input
              name="minutes"
              type="number"
              min={1}
              max={525_600}
              defaultValue={Math.round((method?.tokenSeconds ?? 3600) / 60)}
              dir="ltr"
            />
          </Field>
          <Field label={t("uses")} hint={t("usesHint")} optional={common("optional")}>
            <Input name="uses" type="number" min={1} defaultValue={method?.tokenMaxUses ?? ""} dir="ltr" />
          </Field>
        </div>
      </Advanced>
      <MoreOptions what={t("moreMethod")} />
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={save.isPending}>
          {common("save")}
        </Button>
      </DialogActions>
    </form>
  );
}

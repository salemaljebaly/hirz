"use client";
import { contract, type RotationKind, rotationKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { ServicePicker } from "@/components/connections/service-picker";
import { WithConnection } from "@/components/connections/with-connection";
import { KindDialog } from "@/components/kind-dialog";
import { PlaceFields, usePlace } from "@/components/place-fields";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { DurationSelect } from "@/components/ui/duration";
import { Field, Input } from "@/components/ui/field";
import { Code, Notice } from "@/components/ui/parts";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import type { Rotation } from "./state";

type Props = { current?: Rotation | null; onClose: () => void };
const day = 86_400;
const usual = { days: 30, at: "03:00", overlap: day };

export function RotationForm({ current = null, onClose }: Props) {
  const t = useTranslations("rotations");
  return (
    <KindDialog
      kinds={rotationKinds}
      current={current}
      titles={{
        ...{ new: t("new"), choose: t("chooseText"), find: t("find"), text: t("newText") },
        one: (name) => t("rotateOne", { name }),
      }}
      onClose={onClose}
    >
      {(kind) => (
        <WithConnection
          title={rotationKinds[kind].title}
          needed={rotationKinds[kind].connection}
          current={current?.connection.id}
        >
          {(given) => <Details kind={kind} current={current} onClose={onClose} {...given} />}
        </WithConnection>
      )}
    </KindDialog>
  );
}

function Details({
  kind,
  current = null,
  connection,
  field,
  another,
  onClose,
}: Props & { kind: RotationKind; connection: string; field: ReactNode; another: ReactNode }) {
  const t = useTranslations("rotations");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const facts = rotationKinds[kind];
  const form = useSettingsForm(facts.settings, current?.settings);
  const place = usePlace();
  const [names, setNames] = useState<Record<string, string>>(current?.names ?? facts.fields);
  const [plan, setPlan] = useState({
    days: current?.days ?? usual.days,
    at: current?.at ?? usual.at,
    overlap: current?.overlap ?? usual.overlap,
  });
  const create = useChange(contract.rotations.create, { onDone: onClose, quiet: true });
  const update = useChange(contract.rotations.update, { onDone: onClose, quiet: true });
  const error = create.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    const { environment, path } = place;
    const shared = { name, connection, ...plan };
    if (current) update.mutate({ project: project.slug, rotation: current.id, body: shared });
    else
      create.mutate({
        project: project.slug,
        body: { ...shared, kind, environment, path, settings: form.read(), names },
      });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")}>
          <Input name="name" defaultValue={current?.name ?? facts.title} required maxLength={100} />
        </Field>
        {field}
        {!current && <PlaceFields place={place} />}
      </div>
      {!current && (
        <SettingsFields
          form={form}
          of={`rotation_${kind}`}
          error={error}
          pick={({ set, ...rest }) => (
            <ServicePicker
              key={connection}
              of="rotation"
              {...{ kind, connection }}
              given={form.read}
              onChange={set}
              {...rest}
            />
          )}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("every")}>
          <DurationSelect
            label={t("every")}
            value={plan.days * day}
            onChange={(seconds) => setPlan({ ...plan, days: seconds / day })}
            choices={[1, 7, 14, 30, 60, 90, 180, 365].map((days) => days * day)}
          />
        </Field>
        <Field label={t("at")} hint={t("atHint")}>
          <Input
            type="time"
            value={plan.at}
            onValueChange={(at) => setPlan({ ...plan, at: String(at) })}
            required
            dir="ltr"
          />
        </Field>
      </div>
      <Advanced used={plan.overlap !== usual.overlap || JSON.stringify(names) !== JSON.stringify(facts.fields)}>
        <div className="grid gap-4 rounded-xl border border-line p-4">
          <Field label={t("overlap")} hint={t("overlapHint")}>
            <DurationSelect
              label={t("overlap")}
              value={plan.overlap}
              onChange={(overlap) => setPlan({ ...plan, overlap })}
              choices={[0, 3600, 6 * 3600, day, 3 * day, 7 * day]}
              zero={t("atOnce")}
            />
          </Field>
          {!current && (
            <div className="grid gap-4 sm:grid-cols-2">
              {Object.keys(facts.fields).map((part) => (
                <Field key={part} label={t("nameOf", { part })}>
                  <Input
                    value={names[part] ?? ""}
                    onValueChange={(next) => setNames({ ...names, [part]: String(next) })}
                    pattern="[^\s\/=:]+"
                    required
                    dir="ltr"
                    spellCheck={false}
                  />
                </Field>
              ))}
            </div>
          )}
        </div>
      </Advanced>
      <p className="text-[13px] text-muted">
        {t.rich("writes", { names: () => <Code>{Object.values(names).join(", ")}</Code> })}
      </p>
      <div className="flex flex-wrap gap-2">
        {another}
        <MoreOptions what={t("moreOptions")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {current ? common("save") : t("begin")}
        </Button>
      </DialogActions>
    </form>
  );
}

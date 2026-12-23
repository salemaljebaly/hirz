"use client";
import { contract, type SyncKind, syncKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { WithConnection } from "@/components/connections/with-connection";
import { KindDialog } from "@/components/kind-dialog";
import { PlaceFields, usePlace } from "@/components/place-fields";
import { useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { MoreOptions } from "@/lib/advanced";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { OptionFields, type Sync, TargetFields, usualOptions } from "./fields";

type Props = { current?: Sync | null; onClose: () => void; onDone: (sync: Sync) => void };

export function SyncForm({ current = null, ...rest }: Props) {
  const t = useTranslations("syncs");
  return (
    <KindDialog
      kinds={syncKinds}
      current={current}
      titles={{
        ...{ new: t("new"), choose: t("chooseText"), find: t("find"), text: t("newText") },
        one: (name) => t("to", { name }),
      }}
      onClose={rest.onClose}
    >
      {(kind) => (
        <WithConnection {...syncKinds[kind]} needed={syncKinds[kind].connection} current={current?.connection.id}>
          {(given) => <Details kind={kind} current={current} {...given} {...rest} />}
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
  onDone,
}: Props & { kind: SyncKind; connection: string; field: ReactNode; another: ReactNode }) {
  const t = useTranslations("syncs");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { title, target } = syncKinds[kind];
  const form = useSettingsForm(target, current?.target);
  const place = usePlace();
  const [options, setOptions] = useState(current?.options ?? usualOptions);
  const create = useChange(contract.syncs.create, { onDone, quiet: true });
  const update = useChange(contract.syncs.update, { onDone, quiet: true });
  const error = create.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    const { environment, path } = place;
    const shared = { name, connection, target: form.read(), ...options };
    if (current) update.mutate({ project: project.slug, sync: current.id, body: shared });
    else create.mutate({ project: project.slug, body: { ...shared, kind, environment, path } });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")}>
          <Input name="name" defaultValue={current?.name ?? title} required maxLength={100} />
        </Field>
        {field}
        {!current && <PlaceFields place={place} hint={t("folderHint")} />}
      </div>
      <fieldset className="grid gap-4">
        <legend className="mb-3 flex w-full items-center gap-3 border-b border-line pb-2 font-semibold">
          {t("where", { name: title })}
        </legend>
        <TargetFields kind={kind} connection={connection} form={form} error={error} />
      </fieldset>
      <OptionFields kind={kind} value={options} onChange={setOptions} />
      <div className="flex flex-wrap gap-2">
        {another}
        <MoreOptions what={t("moreOptions")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {current ? common("save") : t("look")}
        </Button>
      </DialogActions>
    </form>
  );
}

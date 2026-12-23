"use client";
import { type Answer, contract, type DynamicKind, dynamicKinds } from "@hirz/contracts";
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
import { Notice } from "@/components/ui/parts";
import { MoreOptions } from "@/lib/advanced";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

export type DynamicSecret = Answer<typeof contract.dynamic.list>["items"][number];
type Props = {
  current?: DynamicSecret | null;
  onClose: () => void;
  onDone: (made: DynamicSecret) => void;
};
type Given = { connection: string | null; field?: ReactNode; another?: ReactNode };
const hour = 3600;
export const usualTimes = [300, 900, 1800, hour, 4 * hour, 8 * hour, 24 * hour, 7 * 24 * hour, 30 * 24 * hour];

export function DynamicForm({ current = null, ...rest }: Props) {
  const t = useTranslations("dynamic");
  return (
    <KindDialog
      kinds={dynamicKinds}
      current={current}
      titles={{
        ...{ new: t("new"), choose: t("chooseText"), find: t("find"), text: t("newText") },
        one: (name) => t("makeOne", { name }),
      }}
      onClose={rest.onClose}
    >
      {(kind) => {
        const details = (given: Given) => <Details kind={kind} current={current} {...given} {...rest} />;
        const { title, connection } = dynamicKinds[kind];
        return connection.length ? (
          <WithConnection title={title} needed={connection} current={current?.connection?.id}>
            {details}
          </WithConnection>
        ) : (
          details({ connection: null })
        );
      }}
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
}: Props & Given & { kind: DynamicKind }) {
  const t = useTranslations("dynamic");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const facts = dynamicKinds[kind] as (typeof dynamicKinds)[DynamicKind] & { longest?: number; shortest?: number };
  const form = useSettingsForm(facts.settings, current?.settings);
  const place = usePlace("first");
  const longest = facts.longest ?? 24 * hour;
  const [times, setTimes] = useState({
    usual: current?.usual ?? Math.min(hour, longest),
    longest: current?.longest ?? longest,
  });
  // Something is made and taken away again before it is stored, which takes a moment.
  const create = useChange(contract.dynamic.create, { onDone, quiet: true });
  const update = useChange(contract.dynamic.update, { onDone, quiet: true });
  const error = create.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    const { environment, path } = place;
    const shared = { name, settings: form.read(), ...times };
    if (current)
      update.mutate({
        project: project.slug,
        dynamic: current.id,
        body: { ...shared, ...(connection && { connection }) },
      });
    else create.mutate({ project: project.slug, body: { ...shared, kind, connection, environment, path } });
  };
  const choices = usualTimes.filter((time) => time >= (facts.shortest ?? 0) && time <= (facts.longest ?? Infinity));
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")} hint={t("nameHint")}>
          <Input
            name="name"
            defaultValue={current?.name ?? kind}
            required
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={60}
            dir="ltr"
            spellCheck={false}
          />
        </Field>
        {field}
        {!current && <PlaceFields place={place} />}
      </div>
      <SettingsFields
        form={form}
        of={`dynamic_${kind}`}
        error={error}
        kept={!!current?.hasSecret}
        pick={({ set, ...rest }) =>
          connection ? (
            <ServicePicker
              key={connection}
              of="dynamic"
              {...{ kind, connection }}
              given={form.read}
              onChange={set}
              {...rest}
            />
          ) : null
        }
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("usual")} hint={t("usualHint")}>
          <DurationSelect
            label={t("usual")}
            value={times.usual}
            onChange={(usual) => setTimes({ usual, longest: Math.max(usual, times.longest) })}
            choices={choices}
          />
        </Field>
        <Field label={t("longest")} hint={t("longestHint")}>
          <DurationSelect
            label={t("longest")}
            value={times.longest}
            onChange={(longest) => setTimes({ longest, usual: Math.min(longest, times.usual) })}
            choices={choices}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        {another}
        <MoreOptions what={t("moreOptions")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {t(current ? "tryAndSave" : "tryAndMake")}
        </Button>
      </DialogActions>
    </form>
  );
}

"use client";
import { contract, type MigrationKind, migrationKinds } from "@hirz/contracts";
import { Plug } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useMemo, useState } from "react";
import { ConnectService } from "@/components/connections/connect";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Empty, Notice } from "@/components/ui/parts";
import { Picker } from "@/components/ui/picker";
import { Select } from "@/components/ui/select";
import { useApi, useErrorText } from "@/lib/api";
import { useSession } from "@/lib/session";
import { type ChosenFile, FileChoice } from "./files";

export type Wanted = Parameters<typeof useApi<typeof contract.migrations.compare>>[1] & object;
type Body = Wanted["body"];
const fresh = "-";

function SourcePicker({
  kind,
  connection,
  field,
  ...rest
}: {
  kind: MigrationKind;
  connection: string;
  field: string;
  label: string;
  value: string;
  required: boolean;
  onChange: (value: string) => void;
}) {
  const text = useErrorText();
  const [asked, setAsked] = useState(false);
  const { data, error, isFetching } = useApi(
    contract.migrations.choices,
    { body: { kind, connection, field } },
    { enabled: asked },
  );
  return (
    <Picker
      {...rest}
      choices={data?.items ?? []}
      loading={isFetching && !data}
      problem={error ? text(error) : undefined}
      onOpen={() => setAsked(true)}
    />
  );
}

/** What to read and where to put it. Nothing is written before somebody has seen the report. */
export function MoveFrom({
  kind,
  busy,
  error,
  onBack,
  onDone,
}: {
  kind: MigrationKind;
  busy: boolean;
  error: unknown;
  onBack: () => void;
  onDone: (body: Body) => void;
}) {
  const t = useTranslations("migrate");
  const text = useErrorText();
  const { can } = useSession();
  const { title, connection: needed, source } = migrationKinds[kind];
  const isFiles = kind === "files";
  const type = useMemo(
    () => (kind === "files" ? migrationKinds.files.source.omit({ files: true, name: true }) : source),
    [kind, source],
  );
  const form = useSettingsForm(type);
  const { data: connections } = useApi(contract.connections.list, {}, { enabled: !!needed });
  const { data: projects } = useApi(contract.projects.list);
  const usable = connections?.items.filter((one) => one.kind === needed) ?? [];
  const [chosen, setChosen] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [project, setProject] = useState(fresh);
  const [name, setName] = useState("");
  const [replace, setReplace] = useState(false);
  const connection = chosen ?? usable[0]?.id;
  const connect = needed && can("connections.manage") && (
    <Button
      size="sm"
      className="justify-self-start"
      icon={<Plug className="size-3.5" />}
      onClick={() => setConnecting(true)}
    >
      {t(usable.length ? "another" : "connect", { name: title })}
    </Button>
  );
  const dialog = connecting && needed && (
    <ConnectService kinds={[needed]} onClose={() => setConnecting(false)} onDone={({ id }) => setChosen(id)} />
  );
  if (needed && !connections) return null;
  if (needed && !connection)
    return (
      <>
        <Empty icon={<Plug />} title={t("notConnected", { name: title })} action={connect}>
          {t(connect ? "notConnectedText" : "notConnectedMember")}
        </Empty>
        {dialog}
      </>
    );
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (event.target !== event.currentTarget) return;
    const own = name.trim();
    onDone({
      kind,
      ...(needed && connection && { connection }),
      source: { ...form.read(), ...(isFiles && { files, ...(own && { name: own }) }) },
      to: project === fresh ? (own ? { name: own } : {}) : { project },
      replace,
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-5">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      {isFiles ? (
        <FileChoice
          files={files}
          onChange={(next, folder) => {
            setFiles(next);
            if (folder && !name) setName(folder);
          }}
        />
      ) : (
        <Field label={t("connection")}>
          <Select
            label={t("connection")}
            value={connection ?? null}
            onChange={setChosen}
            options={usable.map((one) => ({ value: one.id, label: one.name }))}
          />
        </Field>
      )}
      <SettingsFields
        form={form}
        of={`migration_${kind}`}
        error={error}
        pick={({ field, set, ...rest }) => (
          <SourcePicker key={connection} {...{ kind, field }} connection={connection!} onChange={set} {...rest} />
        )}
      />
      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <Field label={t("into")}>
          <Select
            label={t("into")}
            value={project}
            onChange={setProject}
            options={[
              ...(can("projects.create") ? [{ value: fresh, label: t("newProject") }] : []),
              ...(projects?.items ?? []).map((one) => ({ value: one.slug, label: one.name })),
            ]}
          />
        </Field>
        {project === fresh && (
          <Field label={t("name")} {...(!isFiles && { hint: t("nameHint") })}>
            <Input value={name} onValueChange={setName} maxLength={100} required={isFiles} />
          </Field>
        )}
      </div>
      {project !== fresh && (
        <Toggle label={t("replace")} hint={t("replaceHint")} checked={replace} onCheckedChange={setReplace} />
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        {connect || <span />}
        <DialogActions onCancel={onBack}>
          <Button type="submit" look="primary" busy={busy} disabled={isFiles && !files.length}>
            {t(busy ? "reading" : "look")}
          </Button>
        </DialogActions>
      </div>
      {dialog}
    </form>
  );
}

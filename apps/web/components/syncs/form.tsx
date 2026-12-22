"use client";
import { type ConnectionKind, contract, type SyncKind, syncKinds } from "@hirz/contracts";
import { Plug } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useMemo, useState } from "react";
import { ConnectService } from "@/components/connections/connect";
import { useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Gallery } from "@/components/ui/gallery";
import { Empty, Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";
import { OptionFields, type Sync, TargetFields, usualOptions } from "./fields";

const kinds = (Object.keys(syncKinds) as SyncKind[]).sort((a, b) =>
  syncKinds[a].title.localeCompare(syncKinds[b].title),
);

/** Choose a service first. Those that are connected already come first. */
export function SyncForm({
  current = null,
  onClose,
  onDone,
}: {
  current?: Sync | null;
  onClose: () => void;
  onDone: (sync: Sync) => void;
}) {
  const t = useTranslations("syncs");
  const project = useProject();
  const [kind, setKind] = useState(current?.kind);
  const { data: usable } = useApi(contract.connections.usable, { project: project.slug });
  const tiles = useMemo(() => {
    const have = new Set(usable?.items.map((one) => one.kind));
    const connected = (key: SyncKind) => (syncKinds[key].connection as ConnectionKind[]).some((one) => have.has(one));
    return kinds
      .map((key) => ({ key, title: syncKinds[key].title, ...(connected(key) && { hint: t("connected") }) }))
      .sort((a, b) => Number("hint" in b) - Number("hint" in a));
  }, [usable, t]);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={current?.name ?? (kind ? t("to", { name: syncKinds[kind].title }) : t("new"))}
      description={kind ? t("newText") : t("chooseText")}
    >
      {!kind ? (
        <Gallery label={t("find")} tiles={tiles} onPick={setKind} />
      ) : (
        usable && (
          <Details
            kind={kind}
            current={current}
            connections={usable.items.filter((one) => (syncKinds[kind].connection as string[]).includes(one.kind))}
            onClose={onClose}
            onDone={onDone}
          />
        )
      )}
    </Dialog>
  );
}

function Details({
  kind,
  current,
  connections,
  onClose,
  onDone,
}: {
  kind: SyncKind;
  current: Sync | null;
  connections: { id: string; name: string; account: string | null }[];
  onClose: () => void;
  onDone: (sync: Sync) => void;
}) {
  const t = useTranslations("syncs");
  const common = useTranslations("common");
  const text = useErrorText();
  const { can } = useSession();
  const project = useProject();
  const { title, connection: needed, target } = syncKinds[kind];
  const form = useSettingsForm(target, current?.target);
  const [chosen, setChosen] = useState(current?.connection.id);
  const [connecting, setConnecting] = useState(false);
  const [environment, setEnvironment] = useState(project.environments.at(-1)?.slug ?? "");
  const [options, setOptions] = useState(current?.options ?? usualOptions);
  const create = useChange(contract.syncs.create, { onDone, quiet: true });
  const update = useChange(contract.syncs.update, { onDone, quiet: true });
  const connection = chosen ?? connections[0]?.id;
  const error = create.error ?? update.error;
  const connect = can("connections.manage") && (
    <Button size="sm" icon={<Plug className="size-3.5" />} onClick={() => setConnecting(true)}>
      {t(connections.length ? "another" : "connectFirst", { name: title })}
    </Button>
  );
  const dialog = connecting && (
    <ConnectService
      kinds={needed as ConnectionKind[]}
      onClose={() => setConnecting(false)}
      onDone={({ id }) => setChosen(id)}
    />
  );
  if (!connection)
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
    // The window for a new connection sits inside this form, for React at least.
    if (event.target !== event.currentTarget) return;
    const { name = "", path = "/" } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const shared = { name, connection, target: form.read(), ...options };
    if (current) update.mutate({ project: project.slug, sync: current.id, body: shared });
    else create.mutate({ project: project.slug, body: { ...shared, kind, environment, path: path || "/" } });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")}>
          <Input name="name" defaultValue={current?.name ?? title} required maxLength={100} />
        </Field>
        <Field label={t("connection")}>
          <div className="flex gap-2">
            <Select
              label={t("connection")}
              value={connection}
              onChange={setChosen}
              className="min-w-0 grow"
              options={connections.map((one) => ({ value: one.id, label: one.name }))}
            />
          </div>
        </Field>
        {!current && (
          <>
            <Field label={t("environment")}>
              <Select
                label={t("environment")}
                value={environment}
                onChange={setEnvironment}
                options={project.environments.map((e) => ({ value: e.slug, label: e.name }))}
              />
            </Field>
            <Field label={t("folder")} hint={t("folderHint")}>
              <Input name="path" defaultValue="/" dir="ltr" spellCheck={false} />
            </Field>
          </>
        )}
      </div>
      <fieldset className="grid gap-4">
        <legend className="mb-3 flex w-full items-center gap-3 border-b border-line pb-2 font-semibold">
          {t("where", { name: title })}
        </legend>
        <TargetFields kind={kind} connection={connection} form={form} error={error} />
      </fieldset>
      <OptionFields kind={kind} value={options} onChange={setOptions} />
      <div className="flex flex-wrap gap-2">
        {connect}
        <MoreOptions what={t("moreOptions")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {current ? common("save") : t("look")}
        </Button>
      </DialogActions>
      {dialog}
    </form>
  );
}

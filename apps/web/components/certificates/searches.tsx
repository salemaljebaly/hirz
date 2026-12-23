"use client";
import { type Answer, type ConnectionKind, contract, searchKinds } from "@hirz/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Network, PencilLine, Radar, RefreshCw, Server, Ship, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { WayChoice } from "@/components/connections/connect";
import { WithConnection } from "@/components/connections/with-connection";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Badge, Empty, Notice, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";
import { linesOf } from "./parts";

type Search = Answer<typeof contract.certificateSearches.list>["items"][number];
type Kind = Search["kind"];
const icons = { network: Network, kubernetes: Ship, server: Server };
const connections: Record<Exclude<Kind, "network">, readonly ConnectionKind[]> = {
  kubernetes: ["kubernetes"],
  server: ["ssh", "winrm"],
};
const often = ["1", "6", "24", "168", "never"] as const;

/** Where this project looks for certificates that nobody has written down. */
export function Searches({ onFound }: { onFound: () => void }) {
  const t = useTranslations("certificates.searches");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { ago } = useDates();
  const manage = project.can("certificates.manage");
  const [open, setOpen] = useState<"new" | { edit: Search } | { remove: Search }>();
  const close = () => setOpen(undefined);
  const { data, error } = useApi(
    contract.certificateSearches.list,
    { project: project.slug },
    { refetchInterval: (now) => (now?.items.some(({ busy }) => busy) ? 1500 : false) },
  );
  // What it brought belongs to the list of certificates, which nobody has asked for since.
  const queries = useQueryClient();
  const busy = data?.items.filter((one) => one.busy).length ?? 0;
  const before = useRef(busy);
  useEffect(() => {
    if (busy < before.current) void queries.invalidateQueries();
    before.current = busy;
  }, [busy, queries]);
  const run = useChange(contract.certificateSearches.run);
  const remove = useChange(contract.certificateSearches.delete, { onDone: close });
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-40 rounded-xl" />;
  const add = manage && (
    <Button icon={<Radar className="size-4" />} onClick={() => setOpen("new")}>
      {t("add")}
    </Button>
  );
  return (
    <>
      {data.items.length === 0 ? (
        <Empty icon={<Radar />} title={t("empty")} action={add}>
          {t("emptyText")}
        </Empty>
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-prose text-muted">{t("text")}</p>
            {add}
          </div>
          {data.items.map((one) => {
            const Icon = icons[one.kind];
            return (
              <RecordCard
                key={one.id}
                title={
                  <>
                    <Icon className="size-4 text-muted" aria-hidden />
                    <bdi>{one.name}</bdi>
                  </>
                }
                badges={
                  <>
                    <Badge>{t(`kinds.${one.kind}`)}</Badge>
                    {one.busy && <Badge tone="info">{t("busy")}</Badge>}
                  </>
                }
                text={[
                  one.lastRunAt ? t("looked", { when: ago(one.lastRunAt) }) : t("neverLooked"),
                  ...(one.through ? [t("through", { name: apart(one.through.name) })] : []),
                  one.everyHours ? t("every", { hours: one.everyHours }) : t("byHand"),
                ].join(" · ")}
                actions={
                  <>
                    {one.found > 0 && (
                      <Button size="sm" onClick={onFound}>
                        {t("found", { count: one.found })}
                      </Button>
                    )}
                    {manage && (
                      <>
                        <IconButton
                          label={t("again", { name: one.name })}
                          icon={<RefreshCw className="size-4" />}
                          disabled={one.busy}
                          onClick={() => run.mutate({ project: project.slug, search: one.id })}
                        />
                        <IconButton
                          label={common("editOne", { name: one.name })}
                          icon={<PencilLine className="size-4" />}
                          onClick={() => setOpen({ edit: one })}
                        />
                        <IconButton
                          label={common("removeOne", { name: one.name })}
                          icon={<Trash2 className="size-4" />}
                          onClick={() => setOpen({ remove: one })}
                        />
                      </>
                    )}
                  </>
                }
              >
                {one.problem && (
                  <p className="text-[13px] text-warn">
                    {t("problem")} <bdi>{one.problem}</bdi>
                  </p>
                )}
                {!one.problem && one.lastRunAt && !one.found && (
                  <p className="text-[13px] text-muted">{t("nothing", { count: one.looked })}</p>
                )}
              </RecordCard>
            );
          })}
        </div>
      )}
      {open === "new" && <SearchForm onClose={close} />}
      {typeof open === "object" && "edit" in open && <SearchForm current={open.edit} onClose={close} />}
      {typeof open === "object" && "remove" in open && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.remove.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, search: open.remove.id })}
        />
      )}
    </>
  );
}

const lists = ["targets", "ports", "names", "namespaces", "folders"] as const;
const lines = (value: unknown) => (Array.isArray(value) ? value.join("\n") : "");
const pathsOf = (value: FormDataEntryValue | null) =>
  String(value)
    .split("\n")
    .map((path) => path.trim())
    .filter(Boolean);

function SearchForm({ current, onClose }: { current?: Search; onClose: () => void }) {
  const t = useTranslations("certificates.searches");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [kind, setKind] = useState<Kind>(current?.kind ?? "network");
  const now = (current?.settings ?? {}) as Record<string, any>;
  const [gateway, setGateway] = useState<string | null>(now.gateway ?? null);
  const [everySecret, setEverySecret] = useState<boolean>(now.everySecret ?? false);
  const [hours, setHours] = useState(current ? String(current.everyHours ?? "never") : "24");
  const done = () => {
    say(t(current ? "saved" : "started"));
    onClose();
  };
  const create = useChange(contract.certificateSearches.create, { quiet: true, onDone: done });
  const update = useChange(contract.certificateSearches.update, { quiet: true, onDone: done });
  const error = create.error ?? update.error;
  const problem = (name: string) => fieldProblem(error, `settings.${name}`);
  const submit = (event: FormEvent<HTMLFormElement>, connection?: string) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // What easy mode does not show stays as it was.
    const list = (name: string) => (form.has(name) ? linesOf(form.get(name)) : (now[name] ?? []));
    const settings = {
      network: { targets: list("targets"), ports: list("ports").map(Number), names: list("names"), gateway },
      kubernetes: { connection, namespaces: list("namespaces"), everySecret },
      // A folder may have spaces in its name.
      server: { connection, folders: form.has("folders") ? pathsOf(form.get("folders")) : (now.folders ?? []) },
    }[kind];
    // The server gives the fields back in an order of its own.
    const same = Object.entries(settings).every(([key, value]) => JSON.stringify(value) === JSON.stringify(now[key]));
    const name = String(form.get("name")).trim();
    const everyHours = hours === "never" ? null : Number(hours);
    if (current)
      update.mutate({
        ...{ project: project.slug, search: current.id },
        body: { name, everyHours, ...(!same && { settings }) },
      });
    else create.mutate({ project: project.slug, body: { name, kind, settings, everyHours } });
  };
  const area = (name: (typeof lists)[number], optional = true, rows = 2) => (
    <Field
      label={t(name)}
      hint={t(`${name}Hint`)}
      error={problem(name)}
      {...(optional && { optional: common("optional") })}
    >
      <Textarea
        name={name}
        required={!optional}
        rows={rows}
        dir="ltr"
        spellCheck={false}
        defaultValue={lines(now[name])}
      />
    </Field>
  );
  const form = (inner: ReactNode, connection?: string) => (
    <form onSubmit={(event) => submit(event, connection)} className="grid gap-4">
      {!!error && !lists.some(problem) && <Notice tone="bad">{text(error)}</Notice>}
      <Field label={common("name")}>
        <Input name="name" required maxLength={64} defaultValue={current?.name ?? ""} />
      </Field>
      {inner}
      <Field label={t("often")}>
        <Select
          label={t("often")}
          value={hours}
          onChange={setHours}
          options={[...new Set([...often, hours])].map((value) => ({
            value,
            label: value === "never" ? t("byHand") : t("every", { hours: Number(value) }),
          }))}
        />
      </Field>
      <MoreOptions what={t(`more.${kind}`)} />
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {t(current ? "save" : "look")}
        </Button>
      </DialogActions>
    </form>
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title={current ? common("editOne", { name: current.name }) : t("add")}
      description={t("addText")}
    >
      <div className="grid gap-4">
        {!current && (
          <Field label={t("where")} hint={t(`kindHints.${kind}`)}>
            <Select
              label={t("where")}
              value={kind}
              onChange={setKind}
              options={searchKinds.map((value) => ({ value, label: t(`kinds.${value}`) }))}
            />
          </Field>
        )}
        {kind === "network" ? (
          form(
            <>
              {area("targets", false, 3)}
              <WayChoice value={gateway} onChange={setGateway} />
              <Advanced>
                {area("names")}
                {area("ports", true, 1)}
              </Advanced>
            </>,
          )
        ) : (
          <WithConnection key={kind} title={t(`kinds.${kind}`)} needed={connections[kind]} current={now.connection}>
            {({ connection, field, another }) => (
              <>
                {another && <div>{another}</div>}
                {form(
                  <>
                    {field}
                    <Advanced>
                      {kind === "kubernetes" ? (
                        <>
                          {area("namespaces")}
                          <Toggle
                            label={t("everySecret")}
                            hint={t("everySecretHint")}
                            checked={everySecret}
                            onCheckedChange={setEverySecret}
                          />
                        </>
                      ) : (
                        area("folders")
                      )}
                    </Advanced>
                  </>,
                  connection,
                )}
              </>
            )}
          </WithConnection>
        )}
      </div>
    </Dialog>
  );
}

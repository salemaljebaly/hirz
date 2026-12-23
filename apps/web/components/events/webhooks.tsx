"use client";
import { type Answer, chosenKinds, contract, type EventKind, type Language, webhookSettings } from "@hirz/contracts";
import { Ellipsis, KeyRound, ListChecks, Pause, PencilLine, Play, Plus, Send, Trash2, Webhook } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { KindForm } from "@/components/kind-form";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, Drawer } from "@/components/ui/dialog";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty, Notice, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { localeNames, locales } from "@/i18n/locales";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Hook = Answer<typeof contract.webhooks.list>["items"][number];
type Open = { what: "edit" | "tries" | "key" | "remove"; hook: Hook } | { what: "new" };

/** Programs and channels that are told what happens here. */
export function Webhooks() {
  const t = useTranslations("webhooks");
  const project = useProject();
  const [open, setOpen] = useState<Open>();
  const [key, setKey] = useState<string>();
  const { data } = useApi(contract.webhooks.list, { project: project.slug }, { refetchInterval: 4000 });
  const close = () => setOpen(undefined);
  const add = (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  return (
    <>
      {!data ? (
        <Skeleton className="h-24 rounded-xl" />
      ) : !data.items.length ? (
        <Empty icon={<Webhook />} title={t("empty")} action={add}>
          {t("emptyText")}
        </Empty>
      ) : (
        <>
          {add}
          {data.items.map((hook) => (
            <HookCard key={hook.id} hook={hook} onOpen={(what) => setOpen({ what, hook })} />
          ))}
        </>
      )}
      {(open?.what === "new" || open?.what === "edit") && (
        <HookForm
          current={"hook" in open ? open.hook : null}
          onClose={close}
          onDone={(signingKey) => {
            setKey(signingKey);
            close();
          }}
        />
      )}
      {open?.what === "tries" && <Tries hook={open.hook} onClose={close} />}
      {open?.what === "key" && (
        <RenewKey
          hook={open.hook}
          onClose={close}
          onDone={(signingKey) => {
            setKey(signingKey);
            close();
          }}
        />
      )}
      {open?.what === "remove" && <RemoveHook hook={open.hook} onClose={close} />}
      <Dialog open={!!key} onClose={() => setKey(undefined)} title={t("key")} description={t("keyText")}>
        <CopyBlock value={key ?? ""} />
      </Dialog>
    </>
  );
}

function HookCard({ hook, onOpen }: { hook: Hook; onOpen: (what: Exclude<Open["what"], "new">) => void }) {
  const t = useTranslations("webhooks");
  const common = useTranslations("common");
  const kinds = useTranslations("happened.kinds");
  const { ago } = useDates();
  const project = useProject();
  const place = { project: project.slug, webhook: hook.id };
  const test = useChange(contract.webhooks.test, { onDone: () => say(t("arrived")) });
  const update = useChange(contract.webhooks.update);
  const state = hook.paused ? "paused" : hook.failingSince ? "failing" : "running";
  return (
    <RecordCard
      title={hook.name}
      badges={
        <>
          {hook.name !== t(`names.${hook.kind}`) && <Badge>{t(`names.${hook.kind}`)}</Badge>}
          <Badge tone={{ paused: "neutral", failing: "bad", running: "good" }[state] as "good"}>{t(state)}</Badge>
        </>
      }
      text={
        <>
          {hook.events.length
            ? hook.events.map((kind) => kinds(kind.replace(".", "_") as "sync_failed")).join(common("comma"))
            : t("everything")}
          {" · "}
          {hook.sentAt ? t("sent", { when: ago(hook.sentAt) }) : t("neverSent")}
          {hook.waiting > 0 && ` · ${t("waiting", { count: hook.waiting })}`}
        </>
      }
      actions={
        <>
          <Button
            size="sm"
            icon={<Send className="flip size-3.5" />}
            busy={test.isPending}
            onClick={() => test.mutate(place)}
          >
            {t("test")}
          </Button>
          <Menu trigger={<IconButton label={t("more", { name: hook.name })} icon={<Ellipsis className="size-4" />} />}>
            <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
              {common("edit")}
            </MenuItem>
            <MenuItem icon={<ListChecks />} onSelect={() => onOpen("tries")}>
              {t("tries")}
            </MenuItem>
            <MenuItem
              icon={hook.paused ? <Play className="flip" /> : <Pause />}
              onSelect={() => update.mutate({ ...place, body: { paused: !hook.paused } })}
            >
              {t(hook.paused ? "resume" : "pause")}
            </MenuItem>
            {hook.kind === "http" && (
              <MenuItem icon={<KeyRound />} onSelect={() => onOpen("key")}>
                {t("renewKey")}
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
              {common("remove")}
            </MenuItem>
          </Menu>
        </>
      }
    >
      {hook.lastError && !hook.paused && <Notice tone="bad">{hook.lastError}</Notice>}
    </RecordCard>
  );
}

function HookForm({
  current,
  onClose,
  onDone,
}: {
  current: Hook | null;
  onClose: () => void;
  onDone: (signingKey?: string) => void;
}) {
  const t = useTranslations("webhooks");
  const kindWords = useTranslations("happened.kinds");
  const project = useProject();
  const locale = useLocale() as Language;
  const [language, setLanguage] = useState<Language>(current?.language ?? locale);
  const [events, setEvents] = useState(current?.events ?? []);
  const [environments, setEnvironments] = useState(current?.environments ?? []);
  const [path, setPath] = useState(current?.path ?? "/**");
  const create = useChange(contract.webhooks.create, {
    onDone: ({ signingKey }) => onDone(signingKey ?? undefined),
    quiet: true,
  });
  const update = useChange(contract.webhooks.update, { onDone: () => onDone(), quiet: true });
  const toggle = (list: string[], one: string) =>
    list.includes(one) ? list.filter((other) => other !== one) : [...list, one];
  return (
    <Drawer open wide onClose={onClose} title={current?.name ?? t("new")} description={t("newText")}>
      <KindForm
        kinds={webhookSettings}
        kindName={(kind) => t(`names.${kind}`)}
        kindHint={(kind) => t(`hints.${kind}`)}
        of="webhook"
        current={current}
        onClose={onClose}
        busy={create.isPending || update.isPending}
        error={create.error ?? update.error}
        onSubmit={({ kind, name, settings }) => {
          const shared = {
            name,
            settings,
            language,
            events: events as Exclude<EventKind, "webhook.test">[],
            environments,
            path,
          };
          if (current) update.mutate({ project: project.slug, webhook: current.id, body: shared });
          else create.mutate({ project: project.slug, body: { kind, ...shared } });
        }}
      >
        {(kind) => (
          <>
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-[13px] font-medium">{t("events")}</legend>
              <Checkbox label={t("everything")} checked={!events.length} onCheckedChange={() => setEvents([])} />
              <div className="grid gap-2 sm:grid-cols-2">
                {chosenKinds.map((one) => (
                  <Checkbox
                    key={one}
                    label={kindWords(one.replace(".", "_") as "sync_failed")}
                    checked={events.includes(one)}
                    onCheckedChange={() => setEvents(toggle(events, one))}
                  />
                ))}
              </div>
            </fieldset>
            {kind !== "http" && (
              <Field label={t("language")}>
                <Select
                  label={t("language")}
                  value={language}
                  onChange={setLanguage}
                  options={locales.map((value) => ({ value, label: localeNames[value] }))}
                />
              </Field>
            )}
            <Advanced used={environments.length > 0 || path !== "/**"}>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-[13px] font-medium">{t("environments")}</legend>
                <Checkbox
                  label={t("everyEnvironment")}
                  checked={!environments.length}
                  onCheckedChange={() => setEnvironments([])}
                />
                {project.environments.map(({ slug, name }) => (
                  <Checkbox
                    key={slug}
                    label={name}
                    checked={environments.includes(slug)}
                    onCheckedChange={() => setEnvironments(toggle(environments, slug))}
                  />
                ))}
              </fieldset>
              <Field label={t("path")} hint={t("pathHint")}>
                <Input value={path} onValueChange={setPath} required dir="ltr" spellCheck={false} />
              </Field>
            </Advanced>
            <MoreOptions what={t("moreOptions")} />
          </>
        )}
      </KindForm>
    </Drawer>
  );
}

/** The last tries. From here everything after one of them can be sent again. */
function Tries({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const t = useTranslations("webhooks");
  const kinds = useTranslations("happened.kinds");
  const { ago, full } = useDates();
  const project = useProject();
  const place = { project: project.slug, webhook: hook.id };
  const { data } = useApi(contract.webhooks.tries, place, { refetchInterval: 5000 });
  const replay = useChange(contract.webhooks.replay, { onDone: () => say(t("replaying")) });
  return (
    <Drawer open wide onClose={onClose} title={hook.name} description={t("triesText")}>
      {!data ? (
        <Skeleton className="h-32 rounded-lg" />
      ) : !data.items.length ? (
        <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("noTries")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((one) => (
            <li key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <Badge tone={one.error ? "bad" : "good"}>{t(one.error ? "refused" : "taken")}</Badge>
              <span>{kinds(one.kind.replace(".", "_") as "sync_failed")}</span>
              <time dateTime={one.at} title={full(one.at)} className="text-[13px] text-muted">
                {ago(one.at)}
              </time>
              {/^[1-9]/.test(one.event) && (
                <Button
                  size="sm"
                  look="ghost"
                  className="ms-auto"
                  busy={replay.isPending}
                  onClick={() => replay.mutate({ ...place, body: { after: String(BigInt(one.event) - 1n) } })}
                >
                  {t("replay")}
                </Button>
              )}
              {one.error && <bdi className="basis-full text-[13px] text-bad">{one.error}</bdi>}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

function RenewKey({ hook, onClose, onDone }: { hook: Hook; onClose: () => void; onDone: (key: string) => void }) {
  const t = useTranslations("webhooks");
  const project = useProject();
  const renew = useChange(contract.webhooks.renewKey, { onDone: ({ signingKey }) => onDone(signingKey) });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("renewKey")}
      description={t("renewText")}
      action={t("renew")}
      busy={renew.isPending}
      onConfirm={() => renew.mutate({ project: project.slug, webhook: hook.id })}
    />
  );
}
function RemoveHook({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const t = useTranslations("webhooks");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.webhooks.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("remove", { name: hook.name })}
      description={t("removeText")}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, webhook: hook.id })}
    />
  );
}

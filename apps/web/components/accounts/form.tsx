"use client";
import { type AccountKind, type Answer, ApiError, accountKinds, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { WayChoice } from "@/components/connections/connect";
import { KindDrawer } from "@/components/kind-drawer";
import { PlaceFields, usePlace } from "@/components/place-fields";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { call, useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

export type Account = Answer<typeof contract.accounts.list>["items"][number];
/** What is known already, when an account was found somewhere. */
export type AccountStart = { kind: AccountKind; name: string; settings: Record<string, unknown> };
type Props = { current?: Account; start?: AccountStart; onClose: () => void };

export function AccountForm({ current, start, onClose }: Props) {
  const t = useTranslations("accounts");
  return (
    <KindDrawer
      kinds={accountKinds}
      current={current ?? start ?? null}
      titles={{
        ...{ new: t("add"), choose: t("chooseText"), find: t("find"), text: t("newText") },
        one: (name) => t("addOne", { name }),
      }}
      onClose={onClose}
    >
      {(kind) => <Details {...{ kind, onClose }} {...(current && { current })} {...(start && { start })} />}
    </KindDrawer>
  );
}

/** `privateKey` of `shop-db` becomes SHOP_DB_PRIVATE_KEY. */
const secretName = (account: string, field: string) =>
  `${account}_${field.replace(/[A-Z]/g, (letter) => `_${letter}`)}`.replaceAll("-", "_").toUpperCase();

function Details({ kind, current, start, onClose }: Props & { kind: AccountKind }) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const form = useSettingsForm(accountKinds[kind].settings, (current ?? start)?.settings);
  const place = usePlace("last");
  const [gateway, setGateway] = useState(current?.gateway?.id ?? null);
  const [template, setTemplate] = useState(current?.template.id ?? null);
  const templates = useApi(contract.accountTemplates.list, { project: project.slug });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  /** Secrets that this form made. A second try writes the same ones, and nobody finds them when it is given up. */
  const made = useRef(new Map<string, string>());
  /** Where every change needs a yes, what was typed waits as a request, and the account comes after it. */
  const asked = useRef<{ request: string; what: string }>(undefined);
  const [waiting, setWaiting] = useState(false);
  const at = current ?? place;
  const done = (account: Account) => {
    made.current.clear();
    say(t("works", { name: account.name }));
    onClose();
  };
  const create = useChange(contract.accounts.create, { onDone: done, quiet: true });
  const update = useChange(contract.accounts.update, { onDone: done, quiet: true });
  const failed = problem ?? create.error ?? update.error;
  // Not there yet, because nobody has said yes yet.
  const error = waiting && failed instanceof ApiError && failed.code === "not_found" ? undefined : failed;

  /** What was typed becomes a secret beside the account, and the account points at it. */
  async function kept(name: string, settings: Record<string, unknown>) {
    const typed = Object.entries(settings).filter(
      ([, value]) => !!value && typeof value === "object" && "typed" in value,
    );
    if (!typed.length) return settings;
    const { environment, path } = at;
    const { items } = await call(contract.secrets.list, { project: project.slug, query: { environment, path } });
    const taken = new Set(items.map((one) => one.name));
    const next = { ...settings };
    const secrets = typed.map(([field, value]) => {
      let secret = made.current.get(field) ?? secretName(name, field);
      for (let i = 2; taken.has(secret) && !made.current.has(field); i++) secret = `${secretName(name, field)}_${i}`;
      made.current.set(field, secret);
      next[field] = { environment, path, secret };
      return { name: secret, value: (value as { typed: string }).typed };
    });
    const what = JSON.stringify([environment, path, secrets]);
    if (asked.current?.what === what) return next;
    const { request } = await call(contract.secrets.write, {
      project: project.slug,
      body: { environment, path, secrets },
    });
    asked.current = request ? { request, what } : undefined;
    setWaiting(!!request);
    return request ? null : next;
  }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const { name = "", description = current?.description ?? "" } = given;
    setProblem(undefined);
    setBusy(true);
    try {
      const settings = await kept(name, form.read());
      if (!settings) return;
      const shared = { name, description, settings, gateway, ...(template && { template }) };
      const { environment, path } = place;
      if (current) update.mutate({ project: project.slug, account: current.id, body: shared });
      else create.mutate({ project: project.slug, body: { ...shared, kind, environment, path } });
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => {
    const names = [...made.current.values()];
    const request = asked.current?.request;
    made.current.clear();
    onClose();
    if (request) call(contract.requests.cancel, { project: project.slug, request }).catch(() => undefined);
    else if (names.length)
      call(contract.secrets.delete, {
        project: project.slug,
        body: { environment: at.environment, path: at.path, names },
      }).catch(() => undefined);
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      {waiting && <Notice tone="info">{t("waits", { button: t(current ? "tryAndSave" : "tryAndAdd") })}</Notice>}
      <div className="fields">
        <Field label={common("name")} hint={t("nameHint")}>
          <Input
            name="name"
            defaultValue={current?.name ?? start?.name ?? ""}
            required
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={60}
            dir="ltr"
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        {!current && <PlaceFields place={place} />}
      </div>
      <SettingsFields form={form} of={`account_${kind}`} error={error} typed={project.can("secrets.write")} />
      <Advanced used={!!current?.description}>
        <Field label={t("about")} optional={common("optional")}>
          <Input name="description" defaultValue={current?.description ?? ""} maxLength={500} />
        </Field>
      </Advanced>
      {(templates.data?.items.length ?? 0) > 1 && (
        <Field label={t("template")} hint={t("templateHint")}>
          <Select
            label={t("template")}
            value={template ?? templates.data!.items[0]!.id}
            onChange={setTemplate}
            options={templates.data!.items.map(({ id, name }) => ({ value: id, label: name }))}
          />
        </Field>
      )}
      <WayChoice value={gateway} onChange={setGateway} />
      <MoreOptions what={t("moreOptions")} />
      <DialogActions onCancel={cancel}>
        <Button type="submit" look="primary" busy={busy || create.isPending || update.isPending}>
          {t(current ? "tryAndSave" : "tryAndAdd")}
        </Button>
      </DialogActions>
    </form>
  );
}

"use client";
import { type Answer, contract, type MachineKind } from "@hirz/contracts";
import { ArrowLeft, Plus, ShieldAlert, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { useKindName } from "@/components/machines/kinds";
import { MethodDialog } from "@/components/machines/method";
import { AttributesField, readAttributes } from "@/components/ui/attributes";
import { Button, IconButton } from "@/components/ui/button";
import { Copy, CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Badge, Code, Empty, Notice, Page, Setting, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { apart } from "@/lib/text";
import { useRoleName } from "@/lib/words";

type Machine = Answer<typeof contract.machines.get>;

export default function MachinePage() {
  const { machine: id } = useParams<{ machine: string }>();
  const text = useErrorText();
  const { data, error } = useApi(contract.machines.get, { machine: id });
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64" />;
  return <Details machine={data} />;
}

function Details({ machine }: { machine: Machine }) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const router = useRouter();
  const kindName = useKindName();
  const roleName = useRoleName();
  const { ago, full } = useDates();
  const { can } = useSession();
  const manage = can("machines.manage");
  const [method, setMethod] = useState<MachineKind | "new">();
  const [asking, setAsking] = useState<"cut" | "delete" | "secret" | "token">();
  const close = () => setAsking(undefined);
  const update = useChange(contract.machines.update, { onDone: () => say(common("saved")) });
  const removeMethod = useChange(contract.machines.deleteMethod);
  const cut = useChange(contract.machines.cutOff, {
    onDone: ({ tokens, clientSecrets }) => {
      say(t("cutDone", { count: tokens + clientSecrets }));
      close();
    },
  });
  const remove = useChange(contract.machines.delete, { onDone: () => router.replace("/machines") });
  const revokeSecret = useChange(contract.machines.revokeClientSecret);
  const revokeToken = useChange(contract.machines.revokeToken);
  const universal = machine.signIn.some((m) => m.kind === "universal");
  return (
    <Page
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Link href="/machines" aria-label={common("back")} className="text-muted hover:text-ink">
            <ArrowLeft className="flip size-5" aria-hidden />
          </Link>
          {machine.name}
          {machine.disabled && <Badge tone="bad">{t("disabled")}</Badge>}
        </span>
      }
      description={
        <span className="flex items-center gap-1.5">
          {t("id")} <Code>{machine.id}</Code>
          <Copy value={machine.id} />
        </span>
      }
      actions={
        manage && (
          <Button look="danger" icon={<ShieldAlert className="size-4" />} onClick={() => setAsking("cut")}>
            {t("cut")}
          </Button>
        )
      }
    >
      <Setting
        title={t("signsIn")}
        description={machine.signIn.length ? undefined : t("noMethodText")}
        footer={
          manage && (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setMethod("new")}>
              {t("addMethod")}
            </Button>
          )
        }
      >
        {machine.signIn.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {machine.signIn.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2">
                <button
                  type="button"
                  className="text-start font-medium underline-offset-4 hover:underline"
                  onClick={() => setMethod(m.kind)}
                >
                  {kindName(m.kind)}
                </button>
                <span className="grow text-[13px] text-muted">
                  {t("worksFor", { minutes: Math.round(m.tokenSeconds / 60) })}
                  {m.template && ` · ${m.template.name}`}
                </span>
                {manage && (
                  <IconButton
                    label={t("removeMethod", { name: kindName(m.kind) })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => removeMethod.mutate({ machine: machine.id, kind: m.kind })}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Setting>
      {universal && (
        <Setting
          title={t("secrets")}
          description={t("secretsText")}
          footer={
            manage && (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAsking("secret")}>
                {t("newSecret")}
              </Button>
            )
          }
        >
          {machine.clientSecrets.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {machine.clientSecrets.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <Code>{s.hint}</Code>
                  <span className="grow text-[13px] text-muted">
                    {[
                      s.label,
                      s.maxUses ? t("usedOf", { uses: s.uses, max: s.maxUses }) : null,
                      s.expiresAt ? t("ends", { when: ago(s.expiresAt) }) : t("noEnd"),
                    ]
                      .filter(Boolean)
                      .map(apart)
                      .join(" · ")}
                  </span>
                  {manage && (
                    <IconButton
                      label={t("revoke", { name: s.hint })}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => revokeSecret.mutate({ machine: machine.id, secret: s.id })}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </Setting>
      )}
      <Setting
        title={t("tokens")}
        description={t("tokensText")}
        footer={
          manage && (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAsking("token")}>
              {t("newToken")}
            </Button>
          )
        }
      >
        {machine.tokens.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {machine.tokens.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="font-medium">{token.name}</span>
                <Code>{token.hint}</Code>
                <span className="grow text-[13px] text-muted">
                  {token.expiresAt && (
                    <time dateTime={token.expiresAt} title={full(token.expiresAt)}>
                      {t("ends", { when: ago(token.expiresAt) })}
                    </time>
                  )}
                </span>
                {manage && (
                  <IconButton
                    label={t("revoke", { name: token.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => revokeToken.mutate({ machine: machine.id, token: token.id })}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Setting>
      <Setting title={t("projects")} description={machine.projects.length ? undefined : t("noProjects")}>
        {machine.projects.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {machine.projects.map((p) => (
              <li key={p.slug} className="flex items-center justify-between gap-3 px-3 py-2">
                <Link href={`/projects/${p.slug}/access`} className="font-medium underline-offset-4 hover:underline">
                  {p.name}
                </Link>
                <span className="text-muted">{p.role ? roleName(p.role) : t("extra")}</span>
              </li>
            ))}
          </ul>
        )}
      </Setting>
      {manage && (
        <>
          <Advanced used={machine.role !== "none" || Object.keys(machine.attributes).length > 0}>
            <Rights machine={machine} />
          </Advanced>
          <Setting
            title={t("state")}
            footer={
              <Button size="sm" look="danger" icon={<Trash2 className="size-4" />} onClick={() => setAsking("delete")}>
                {t("delete", { name: machine.name })}
              </Button>
            }
          >
            <Toggle
              label={t("on")}
              hint={t("onHint")}
              checked={!machine.disabled}
              disabled={update.isPending}
              onCheckedChange={(on) => update.mutate({ machine: machine.id, body: { disabled: !on } })}
            />
          </Setting>
        </>
      )}
      <MoreOptions what={t("moreMachine")} />
      {method && (
        <MethodDialog
          machine={machine}
          method={machine.signIn.find((m) => m.kind === method) ?? null}
          onClose={() => setMethod(undefined)}
        />
      )}
      {asking === "cut" && (
        <Confirm
          open
          onClose={close}
          title={t("cut")}
          description={t("cutText", { name: machine.name })}
          action={t("cut")}
          busy={cut.isPending}
          onConfirm={() => cut.mutate({ machine: machine.id })}
        />
      )}
      {asking === "delete" && (
        <Confirm
          open
          onClose={close}
          title={t("delete", { name: machine.name })}
          description={t("deleteText")}
          action={t("delete", { name: machine.name })}
          type={machine.name}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ machine: machine.id })}
        />
      )}
      {asking === "secret" && <NewSecret machine={machine} onClose={close} />}
      {asking === "token" && <NewToken machine={machine} onClose={close} />}
    </Page>
  );
}

function Rights({ machine }: { machine: Machine }) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const roleName = useRoleName();
  const { data: roles } = useApi(contract.organizations.roles, { query: { scope: "organization" } });
  const [role, setRole] = useState(machine.role);
  const update = useChange(contract.machines.update, { onDone: () => say(common("saved")) });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const attributes = readAttributes(String(new FormData(event.currentTarget).get("attributes")));
        update.mutate({ machine: machine.id, body: { role, attributes } });
      }}
    >
      <Setting
        title={t("rights")}
        footer={
          <Button type="submit" size="sm" look="primary" busy={update.isPending}>
            {common("save")}
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("role")} hint={t("roleHint")}>
            <Select
              label={t("role")}
              value={role}
              onChange={setRole}
              options={(roles?.items ?? []).map((r) => ({ value: r.slug, label: roleName(r.slug, r.name) }))}
            />
          </Field>
          <AttributesField value={machine.attributes} />
        </div>
      </Setting>
    </form>
  );
}

function NewSecret({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const create = useChange(contract.machines.createClientSecret);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    create.mutate({
      machine: machine.id,
      body: { label: given.label ?? "", days: Number(given.days) || null, maxUses: Number(given.maxUses) || null },
    });
  };
  if (create.data)
    return (
      <Dialog open wide onClose={onClose} title={t("secretReady")} description={t("shownOnce")}>
        <div className="grid gap-4">
          <CopyBlock
            label={t("newSecret")}
            value={`HIRZ_CLIENT_ID=${create.data.clientId}\nHIRZ_CLIENT_SECRET=${create.data.clientSecret}`}
          />
          <Button className="justify-self-end" look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      </Dialog>
    );
  return (
    <Dialog open onClose={onClose} title={t("newSecret")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t("label")} optional={common("optional")}>
          <Input name="label" maxLength={100} />
        </Field>
        <Advanced>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("days")} optional={common("optional")}>
              <Input name="days" type="number" min={1} max={3650} dir="ltr" />
            </Field>
            <Field label={t("maxUses")} optional={common("optional")}>
              <Input name="maxUses" type="number" min={1} max={1_000_000} dir="ltr" />
            </Field>
          </div>
        </Advanced>
        <MoreOptions what={t("moreSecret")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function NewToken({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const create = useChange(contract.machines.createToken);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    create.mutate({ machine: machine.id, body: { name: given.name!, days: Number(given.days) } });
  };
  return (
    <Dialog
      open
      wide={!!create.data}
      onClose={onClose}
      title={create.data ? t("tokenReady") : t("newToken")}
      description={create.data ? t("shownOnce") : undefined}
    >
      {create.data ? (
        <div className="grid gap-4">
          <CopyBlock label={t("newToken")} value={`HIRZ_TOKEN=${create.data.token}`} />
          <Button className="justify-self-end" look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <Notice tone="warn">{t("tokenWarning")}</Notice>
          <Field label={common("name")}>
            <Input name="name" required maxLength={100} autoFocus />
          </Field>
          <Field label={t("days")}>
            <Input name="days" type="number" min={1} max={3650} defaultValue={90} required dir="ltr" />
          </Field>
          <DialogActions onCancel={onClose}>
            <Button type="submit" look="primary" busy={create.isPending}>
              {common("create")}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

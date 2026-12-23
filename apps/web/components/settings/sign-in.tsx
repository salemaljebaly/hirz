"use client";
import { type Answer, contract, directorySettings, signInSettings } from "@hirz/contracts";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { KindForm } from "@/components/kind-form";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Badge, Notice, Setting } from "@/components/ui/parts";
import { Pairs, RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useRoleName } from "@/lib/words";

type Domain = Answer<typeof contract.signIn.domains>["items"][number];
type Connection = Answer<typeof contract.signIn.connections>["items"][number];
type Directory = Answer<typeof contract.directories.list>["items"][number];

export function SignInSettings() {
  const t = useTranslations("settings.signIn");
  return (
    <>
      <Connections />
      <Domains />
      <Directories />
      <MoreOptions what={t("moreWhat")} />
    </>
  );
}

function Domains() {
  const t = useTranslations("settings.signIn.domains");
  const common = useTranslations("common");
  const { data } = useApi(contract.signIn.domains);
  const { data: connections } = useApi(contract.signIn.connections);
  const { can } = useSession();
  const [removing, setRemoving] = useState<Domain>();
  const [enforcing, setEnforcing] = useState<Domain>();
  const [codes, setCodes] = useState<string[]>();
  const add = useChange(contract.signIn.addDomain);
  const verify = useChange(contract.signIn.verifyDomain);
  const remove = useChange(contract.signIn.removeDomain, { onDone: () => setRemoving(undefined) });
  const enforce = useChange(contract.signIn.enforce, {
    onDone: ({ recoveryCodes }) => {
      setEnforcing(undefined);
      if (recoveryCodes.length) setCodes(recoveryCodes);
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    add.mutate(
      { body: { domain: String(new FormData(form).get("domain")).trim() } },
      { onSuccess: () => form.reset() },
    );
  };
  return (
    <Setting title={t("title")} description={t("text")}>
      {data?.items.map((domain) => (
        <RecordCard
          key={domain.id}
          title={<span dir="ltr">{domain.domain}</span>}
          badges={
            <Badge tone={domain.verified ? "good" : "warn"}>{t(domain.verified ? "verified" : "notVerified")}</Badge>
          }
          actions={
            <>
              {!domain.verified && (
                <Button
                  size="sm"
                  look="primary"
                  busy={verify.isPending}
                  onClick={() => verify.mutate({ domain: domain.id })}
                >
                  {t("verify")}
                </Button>
              )}
              <IconButton
                label={t("remove", { name: domain.domain })}
                icon={<Trash2 className="size-4" />}
                onClick={() => setRemoving(domain)}
              />
            </>
          }
        >
          {!domain.verified ? (
            <>
              <p className="text-muted">{t("record")}</p>
              <Pairs
                items={[
                  { name: t("recordName"), value: <CopyBlock value={domain.record.name} /> },
                  { name: t("recordValue"), value: <CopyBlock value={domain.record.value} /> },
                ]}
              />
            </>
          ) : (
            can("organization.delete") &&
            (domain.enforced || !!connections?.items.length) && (
              <Toggle
                label={t("enforce")}
                hint={domain.enforced ? t("codesLeft", { count: domain.recoveryCodes }) : t("enforceHint")}
                checked={domain.enforced}
                onCheckedChange={(on) =>
                  on ? setEnforcing(domain) : enforce.mutate({ domain: domain.id, body: { on } })
                }
              />
            )
          )}
        </RecordCard>
      ))}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <Field label={t("domain")} className="grow sm:max-w-xs">
          <Input name="domain" required placeholder="example.com" dir="ltr" />
        </Field>
        <Button type="submit" busy={add.isPending}>
          {common("add")}
        </Button>
      </form>
      {enforcing && (
        <Confirm
          open
          onClose={() => setEnforcing(undefined)}
          title={t("enforceTitle", { name: enforcing.domain })}
          description={t("enforceText")}
          action={t("turnOn")}
          busy={enforce.isPending}
          onConfirm={() => enforce.mutate({ domain: enforcing.id, body: { on: true } })}
        />
      )}
      {codes && (
        <Dialog open onClose={() => setCodes(undefined)} title={t("codes")} description={t("codesText")}>
          <CopyBlock value={codes.join("\n")} />
        </Dialog>
      )}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.domain })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ domain: removing.id })}
        />
      )}
    </Setting>
  );
}

function Connections() {
  const t = useTranslations("settings.signIn.connections");
  const common = useTranslations("common");
  const { data } = useApi(contract.signIn.connections);
  const [open, setOpen] = useState<Connection | "new">();
  const [removing, setRemoving] = useState<Connection>();
  const update = useChange(contract.signIn.update);
  const remove = useChange(contract.signIn.delete, { onDone: () => setRemoving(undefined) });
  return (
    <Setting title={t("title")} description={t("text")}>
      {data?.items.map((connection) => (
        <RecordCard
          key={connection.id}
          title={connection.name}
          badges={
            <>
              <Badge>{t(`kinds.${connection.kind}`)}</Badge>
              {connection.disabled && <Badge tone="bad">{t("off")}</Badge>}
            </>
          }
          actions={
            <>
              <a
                href={connection.addresses.start}
                target="_blank"
                rel="noreferrer"
                className="px-2 text-[13px] underline underline-offset-4"
              >
                {t("try")}
              </a>
              <Button
                size="sm"
                onClick={() => update.mutate({ connection: connection.id, body: { disabled: !connection.disabled } })}
              >
                {t(connection.disabled ? "turnOn" : "turnOff")}
              </Button>
              <Button size="sm" onClick={() => setOpen(connection)}>
                {common("edit")}
              </Button>
              <IconButton
                label={t("remove", { name: connection.name })}
                icon={<Trash2 className="size-4" />}
                onClick={() => setRemoving(connection)}
              />
            </>
          }
        />
      ))}
      <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
        {t("new")}
      </Button>
      {open && <ConnectionDrawer connection={open === "new" ? null : open} onClose={() => setOpen(undefined)} />}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ connection: removing.id })}
        />
      )}
    </Setting>
  );
}

function RoleSelect({ value, onChange }: { value: string; onChange: (role: string) => void }) {
  const t = useTranslations("settings.signIn");
  const roleName = useRoleName();
  const { data } = useApi(contract.organizations.roles, { query: { scope: "organization" } });
  return (
    <Field label={t("role")} hint={t("roleHint")}>
      <Select
        label={t("role")}
        value={value}
        onChange={onChange}
        options={(data?.items ?? []).map((r) => ({ value: r.slug, label: roleName(r.slug, r.name) }))}
      />
    </Field>
  );
}

function ConnectionDrawer({ connection, onClose }: { connection: Connection | null; onClose: () => void }) {
  const t = useTranslations("settings.signIn.connections");
  const common = useTranslations("common");
  const [made, setMade] = useState<Connection>();
  const [role, setRole] = useState(connection?.role ?? "member");
  const [groups, setGroups] = useState(connection?.groups ?? []);
  const { data: known } = useApi(contract.groups.list);
  const create = useChange(contract.signIn.create, {
    // A directory has nothing to be told about us.
    onDone: (connection) => (connection.kind === "ldap" ? onClose() : setMade(connection)),
    quiet: true,
  });
  const update = useChange(contract.signIn.update, { onDone: onClose, quiet: true });
  const shown = made ?? connection;
  const addresses = shown && shown.kind !== "ldap" && (
    <div className="mb-5 grid gap-3">
      <p className="text-muted">{t("addresses")}</p>
      <Pairs
        items={[
          { name: t(`callback.${shown.kind}`), value: <CopyBlock value={shown.addresses.callback} /> },
          ...(shown.kind === "saml"
            ? [{ name: t("entity"), value: <CopyBlock value={shown.addresses.entity} /> }]
            : []),
        ]}
      />
    </div>
  );
  if (made)
    return (
      <Dialog open wide onClose={onClose} title={made.name} description={t("made")}>
        {addresses}
        <DialogActions onCancel={onClose}>
          <Button look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </DialogActions>
      </Dialog>
    );
  return (
    <Drawer open wide onClose={onClose} title={connection?.name ?? t("new")} description={t("newText")}>
      {addresses}
      <KindForm
        kinds={signInSettings}
        kindName={(kind) => t(`kinds.${kind}`)}
        kindHint={(kind) => t(`kindHints.${kind}`)}
        of="signIn"
        current={connection}
        onClose={onClose}
        busy={create.isPending || update.isPending}
        error={create.error ?? update.error}
        onSubmit={(given) => {
          const body = { ...given, role, groups: groups.filter((g) => g.from && g.group) };
          if (connection) {
            const { kind: _, ...rest } = body;
            update.mutate({ connection: connection.id, body: rest });
          } else create.mutate({ body });
        }}
      >
        <RoleSelect value={role} onChange={setRole} />
        <Advanced used={groups.length > 0}>
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-[13px] font-medium">{t("groups")}</legend>
            <p className="text-[13px] text-muted">{t("groupsHint")}</p>
            {groups.map((group, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no name of their own until they are saved
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={t("groupThere")}
                  placeholder={t("groupThere")}
                  value={group.from}
                  dir="ltr"
                  onValueChange={(from) =>
                    setGroups(groups.map((g, i) => (i === index ? { ...g, from: String(from) } : g)))
                  }
                />
                <Select
                  label={t("groupHere")}
                  placeholder={t("groupHere")}
                  value={group.group || null}
                  onChange={(id) => setGroups(groups.map((g, i) => (i === index ? { ...g, group: id } : g)))}
                  options={(known?.items ?? []).map((g) => ({ value: g.id, label: g.name }))}
                />
                <IconButton
                  label={common("remove")}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => setGroups(groups.filter((_, i) => i !== index))}
                />
              </div>
            ))}
            <Button
              size="sm"
              className="justify-self-start"
              icon={<Plus className="size-4" />}
              onClick={() => setGroups([...groups, { from: "", group: "" }])}
            >
              {t("addGroup")}
            </Button>
          </fieldset>
        </Advanced>
      </KindForm>
    </Drawer>
  );
}

function Directories() {
  const t = useTranslations("settings.signIn.directories");
  const common = useTranslations("common");
  const { ago } = useDates();
  const { data } = useApi(contract.directories.list);
  const [open, setOpen] = useState<Directory | "new">();
  const [removing, setRemoving] = useState<Directory>();
  const [token, setToken] = useState<{ address: string | null; token: string }>();
  const show = (made: Directory & { token: string | null }) => {
    setOpen(undefined);
    if (made.token) setToken({ address: made.address, token: made.token });
  };
  const create = useChange(contract.directories.create, { onDone: show, quiet: true });
  const update = useChange(contract.directories.update, { onDone: show, quiet: true });
  const sync = useChange(contract.directories.sync, { onDone: () => say(t("synced")) });
  const remove = useChange(contract.directories.delete, { onDone: () => setRemoving(undefined) });
  const current = open === "new" ? null : open;
  const [role, setRole] = useState("member");
  const start = (directory: Directory | "new") => {
    create.reset();
    update.reset();
    setRole(directory === "new" ? "member" : directory.role);
    setOpen(directory);
  };
  return (
    <Setting title={t("title")} description={t("text")}>
      {data?.items.map((directory) => (
        <RecordCard
          key={directory.id}
          title={directory.name}
          badges={
            <>
              <Badge>{t(`kinds.${directory.kind}`)}</Badge>
              {directory.lastError && <Badge tone="bad">{t("failing")}</Badge>}
            </>
          }
          text={
            <>
              {t("counts", { people: directory.people, groups: directory.groups })} ·{" "}
              {directory.lastSeenAt ? t("seen", { when: ago(directory.lastSeenAt) }) : t("neverSeen")}
            </>
          }
          actions={
            <>
              {directory.kind === "github" && (
                <Button
                  size="sm"
                  icon={<RefreshCw className="size-3.5" />}
                  busy={sync.isPending}
                  onClick={() => sync.mutate({ directory: directory.id })}
                >
                  {t("sync")}
                </Button>
              )}
              <Button size="sm" onClick={() => start(directory)}>
                {common("edit")}
              </Button>
              <IconButton
                label={t("remove", { name: directory.name })}
                icon={<Trash2 className="size-4" />}
                onClick={() => setRemoving(directory)}
              />
            </>
          }
        >
          {directory.lastError && <Notice tone="bad">{directory.lastError}</Notice>}
        </RecordCard>
      ))}
      <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => start("new")}>
        {t("new")}
      </Button>
      {open && (
        <Drawer
          open
          wide
          onClose={() => setOpen(undefined)}
          title={current?.name ?? t("new")}
          description={t("newText")}
        >
          <KindForm
            kinds={directorySettings}
            kindName={(kind) => t(`kinds.${kind}`)}
            kindHint={(kind) => t(`kindHints.${kind}`)}
            of="directory"
            current={current ?? null}
            onClose={() => setOpen(undefined)}
            busy={create.isPending || update.isPending}
            error={create.error ?? update.error}
            onSubmit={({ kind, name, settings }) =>
              current
                ? update.mutate({ directory: current.id, body: { name, role, settings } })
                : create.mutate({ body: { kind, name, role, settings } })
            }
          >
            <RoleSelect value={role} onChange={setRole} />
            {current?.kind === "scim" && (
              <Button
                className="justify-self-start"
                onClick={() => update.mutate({ directory: current.id, body: { newToken: true } })}
              >
                {t("newToken")}
              </Button>
            )}
          </KindForm>
        </Drawer>
      )}
      {token && (
        <Dialog open wide onClose={() => setToken(undefined)} title={t("token")} description={t("tokenText")}>
          <Pairs
            items={[
              { name: t("address"), value: <CopyBlock value={token.address ?? ""} /> },
              { name: t("tokenName"), value: <CopyBlock value={token.token} /> },
            ]}
          />
        </Dialog>
      )}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ directory: removing.id })}
        />
      )}
    </Setting>
  );
}

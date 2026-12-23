"use client";
import { type Answer, contract } from "@hirz/contracts";
import {
  Eye,
  MailPlus,
  MoreHorizontal,
  PauseCircle,
  PlayCircle,
  ShieldCheck,
  ShieldOff,
  UserCog,
  UserMinus,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useDeferredValue, useState } from "react";
import { Groups } from "@/components/people/groups";
import { Roles } from "@/components/people/roles";
import { AttributesField, readAttributes } from "@/components/ui/attributes";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useView } from "@/lib/use-view";
import { useRoleName } from "@/lib/words";

type Member = Answer<typeof contract.organizations.members>["items"][number];
const views = ["members", "groups", "invitations", "roles"] as const;

export default function PeoplePage() {
  const t = useTranslations("people");
  const { can } = useSession();
  const [view, setView] = useView<(typeof views)[number]>("members");
  const [inviting, setInviting] = useState(false);
  const [advanced] = useAdvanced();
  const { data: roles } = useApi(contract.organizations.roles, {}, { enabled: can("roles.read") });
  const { data: groups } = useApi(contract.groups.list, {}, { enabled: can("groups.read") });
  const withGroups = can("groups.read") && (advanced || !!groups?.items.length);
  const withRoles = can("roles.read") && (advanced || roles?.items.some((role) => !role.builtIn));
  return (
    <Page
      title={t("title")}
      actions={
        can("members.manage") && (
          <Button look="primary" icon={<MailPlus className="size-4" />} onClick={() => setInviting(true)}>
            {t("invite")}
          </Button>
        )
      }
    >
      <Tabs
        label={t("title")}
        value={view}
        onChange={setView}
        tabs={views
          .filter((v) => (v !== "roles" || withRoles) && (v !== "groups" || withGroups))
          .map((value) => ({ value, title: t(value) }))}
      />
      {view === "members" ? (
        <Members />
      ) : view === "groups" ? (
        <Groups />
      ) : view === "invitations" ? (
        <Invitations />
      ) : (
        <Roles />
      )}
      <MoreOptions what={t("moreWhat")} />
      {inviting && <Invite onClose={() => setInviting(false)} />}
    </Page>
  );
}

function Members() {
  const t = useTranslations("people");
  const common = useTranslations("common");
  const text = useErrorText();
  const roleName = useRoleName();
  const { actor, can } = useSession();
  const [search, setSearch] = useState("");
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(contract.organizations.members, {
    query: { search: wanted },
  });
  const [dialog, setDialog] = useState<{ kind: "role" | "remove" | "assume"; member: Member }>();
  const close = () => setDialog(undefined);
  const update = useChange(contract.organizations.updateMember, {
    onDone: () => {
      say(common("saved"));
      close();
    },
  });
  const remove = useChange(contract.organizations.removeMember, { onDone: close });
  const assume = useChange(contract.organizations.assumeMember, { onDone: () => startAt("/") });
  return (
    <>
      <SearchBox value={search} onChange={setSearch} label={t("search")} className="sm:max-w-xs" />
      <Table<Member>
        label={t("members")}
        rows={rows as Member[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={<Empty title={t("nobody")} />}
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <div className="grid">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {row.name}
                  {row.userId === actor.id && <Badge>{t("you")}</Badge>}
                  {row.suspended && <Badge tone="bad">{t("suspended")}</Badge>}
                </span>
                <span dir="ltr" className="justify-self-start text-[13px] text-muted">
                  {row.email}
                </span>
              </div>
            ),
          },
          {
            key: "role",
            title: t("role"),
            className: "whitespace-nowrap",
            cell: (row) => roleName(row.role),
          },
          {
            key: "second",
            title: t("secondFactor"),
            cell: (row) =>
              row.secondFactor ? (
                <Badge tone="good">
                  <ShieldCheck className="size-3" aria-hidden />
                  {t("on")}
                </Badge>
              ) : (
                <Badge>
                  <ShieldOff className="size-3" aria-hidden />
                  {t("off")}
                </Badge>
              ),
          },
          {
            key: "actions",
            title: <span className="sr-only">{common("more")}</span>,
            end: true,
            cell: (row) =>
              can("members.manage") &&
              row.userId !== actor.id && (
                <Menu
                  trigger={
                    <IconButton
                      label={t("actionsFor", { name: row.name })}
                      icon={<MoreHorizontal className="size-4" />}
                    />
                  }
                >
                  <MenuItem icon={<UserCog />} onSelect={() => setDialog({ kind: "role", member: row })}>
                    {t("changeRole")}
                  </MenuItem>
                  {can("members.assume") && (
                    <MenuItem icon={<Eye />} onSelect={() => setDialog({ kind: "assume", member: row })}>
                      {t("assume")}
                    </MenuItem>
                  )}
                  <MenuItem
                    icon={row.suspended ? <PlayCircle /> : <PauseCircle />}
                    onSelect={() => update.mutate({ member: row.id, body: { suspended: !row.suspended } })}
                  >
                    {row.suspended ? t("resume") : t("suspend")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger icon={<UserMinus />} onSelect={() => setDialog({ kind: "remove", member: row })}>
                    {t("remove")}
                  </MenuItem>
                </Menu>
              ),
          },
        ]}
      />
      {dialog?.kind === "role" && (
        <ChangeRole
          member={dialog.member}
          busy={update.isPending}
          onClose={close}
          onSave={(body) => update.mutate({ member: dialog.member.id, body })}
        />
      )}
      {dialog?.kind === "remove" && (
        <Confirm
          open
          onClose={close}
          title={t("remove")}
          description={t("removeText", { name: dialog.member.name })}
          action={t("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ member: dialog.member.id })}
        />
      )}
      {dialog?.kind === "assume" && (
        <Dialog open onClose={close} title={t("assume")} description={t("assumeText", { name: dialog.member.name })}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              assume.mutate({
                member: dialog.member.id,
                body: { reason: String(new FormData(event.currentTarget).get("reason")) },
              });
            }}
          >
            <Field label={t("reason")}>
              <Input name="reason" required minLength={3} maxLength={300} autoFocus />
            </Field>
            <DialogActions onCancel={close}>
              <Button type="submit" look="primary" busy={assume.isPending}>
                {t("assume")}
              </Button>
            </DialogActions>
          </form>
        </Dialog>
      )}
    </>
  );
}

const useOrganizationRoles = () => {
  const roleName = useRoleName();
  const { data } = useApi(contract.organizations.roles, { query: { scope: "organization" } });
  return (data?.items ?? []).map((r) => ({ value: r.slug, label: roleName(r.slug, r.name) }));
};

function ChangeRole({
  member,
  busy,
  onClose,
  onSave,
}: {
  member: Member;
  busy: boolean;
  onClose: () => void;
  onSave: (body: { role: string; attributes: Record<string, string> }) => void;
}) {
  const t = useTranslations("people");
  const common = useTranslations("common");
  const [role, setRole] = useState(member.role);
  const options = useOrganizationRoles();
  return (
    <Drawer open onClose={onClose} title={t("changeRole")} description={member.name}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const given = new FormData(event.currentTarget).get("attributes");
          onSave({ role, attributes: given === null ? member.attributes : readAttributes(String(given)) });
        }}
      >
        <Field label={t("role")}>
          <Select label={t("role")} value={role} onChange={setRole} options={options} />
        </Field>
        <Advanced used={Object.keys(member.attributes).length > 0}>
          <AttributesField value={member.attributes} />
        </Advanced>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={busy}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

function Invitations() {
  const t = useTranslations("people");
  const text = useErrorText();
  const roleName = useRoleName();
  const { can } = useSession();
  const { ago } = useDates();
  const { data, error, isPending, refetch } = useApi(contract.organizations.invitations);
  const cancel = useChange(contract.organizations.cancelInvitation);
  return (
    <Table
      label={t("invitations")}
      rows={data?.items ?? []}
      rowKey={(row) => row.id}
      loading={isPending}
      error={error && !data ? text(error) : undefined}
      onRetry={() => void refetch()}
      empty={<Empty title={t("noInvitations")} />}
      columns={[
        {
          key: "email",
          title: t("email"),
          className: "w-full",
          cell: (row) => <span dir="ltr">{row.email}</span>,
        },
        {
          key: "role",
          title: t("role"),
          className: "whitespace-nowrap",
          cell: (row) => roleName(row.role),
        },
        {
          key: "ends",
          title: t("ends"),
          className: "whitespace-nowrap text-muted",
          cell: (row) => ago(row.expiresAt),
        },
        {
          key: "actions",
          title: "",
          end: true,
          cell: (row) =>
            can("members.manage") && (
              <IconButton
                label={t("cancelInvitation", { email: row.email })}
                icon={<X className="size-4" />}
                onClick={() => cancel.mutate({ invitation: row.id })}
              />
            ),
        },
      ]}
    />
  );
}

function Invite({ onClose }: { onClose: () => void }) {
  const t = useTranslations("people");
  const common = useTranslations("common");
  const [role, setRole] = useState("member");
  const options = useOrganizationRoles();
  const invite = useChange(contract.organizations.invite);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    invite.mutate({
      body: { email: String(new FormData(event.currentTarget).get("email")), role },
    });
  };
  if (invite.data) {
    return (
      <Drawer open onClose={onClose} title={t("invited")} description={t("invitedText", { email: invite.data.email })}>
        <CopyBlock value={invite.data.link} label={t("copyLink")} />
        <div className="mt-6 flex justify-end">
          <Button look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      </Drawer>
    );
  }
  return (
    <Drawer open onClose={onClose} title={t("invite")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t("email")}>
          <Input name="email" type="email" required dir="ltr" autoFocus />
        </Field>
        <Field label={t("role")} hint={t("roleHint")}>
          <Select label={t("role")} value={role} onChange={setRole} options={options} />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={invite.isPending}>
            {t("invite")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

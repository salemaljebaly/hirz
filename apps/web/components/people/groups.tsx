"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Plus, Trash2, UserMinus, UsersRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Empty, Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { Advanced } from "@/lib/advanced";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRoleName } from "@/lib/words";
import { type Principal, PrincipalSelect, usePrincipals } from "./principals";

type Group = Answer<typeof contract.groups.list>["items"][number];
type Member = Answer<typeof contract.groups.members>["items"][number];
const noRole = "-";

export function Groups() {
  const t = useTranslations("groups");
  const common = useTranslations("common");
  const text = useErrorText();
  const roleName = useRoleName();
  const { can } = useSession();
  const { data, error, isPending, refetch } = useApi(contract.groups.list);
  const [open, setOpen] = useState<string>();
  const [making, setMaking] = useState(false);
  const [deleting, setDeleting] = useState<Group>();
  const remove = useChange(contract.groups.delete, { onDone: () => setDeleting(undefined) });
  const manage = can("groups.manage");
  const add = (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setMaking(true)}>
      {t("new")}
    </Button>
  );
  const group = data?.items.find((g) => g.id === open);
  return (
    <>
      {manage && !!data?.items.length && add}
      <Table<Group>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={
          <Empty icon={<UsersRound />} title={t("empty")} action={manage && add}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="text-start font-medium underline-offset-4 hover:underline"
                  onClick={() => setOpen(row.id)}
                >
                  {row.name}
                </button>
                {row.managedBy && <Badge tone="info">{t("managed")}</Badge>}
              </span>
            ),
          },
          { key: "members", title: t("members"), cell: (row) => row.members },
          {
            key: "role",
            title: t("role"),
            className: "whitespace-nowrap",
            cell: (row) => (row.role ? roleName(row.role) : <span className="text-muted">{t("noRole")}</span>),
          },
          ...(manage
            ? [
                {
                  key: "actions",
                  title: <span className="sr-only">{common("more")}</span>,
                  end: true,
                  cell: (row: Group) =>
                    !row.managedBy && (
                      <IconButton
                        label={t("delete", { name: row.name })}
                        icon={<Trash2 className="size-4" />}
                        onClick={() => setDeleting(row)}
                      />
                    ),
                },
              ]
            : []),
        ]}
      />
      {making && <NewGroup onClose={() => setMaking(false)} onMade={setOpen} />}
      {group && <GroupDrawer key={group.id} group={group} onClose={() => setOpen(undefined)} />}
      {deleting && (
        <Confirm
          open
          onClose={() => setDeleting(undefined)}
          title={t("deleteTitle", { name: deleting.name })}
          description={t("deleteText")}
          action={common("delete")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ group: deleting.id })}
        />
      )}
    </>
  );
}

function RoleField({ value, onChange }: { value: string | null; onChange: (role: string | null) => void }) {
  const t = useTranslations("groups");
  const roleName = useRoleName();
  const { data: roles } = useApi(contract.organizations.roles, { query: { scope: "organization" } });
  return (
    <Field label={t("role")} hint={t("roleHint")}>
      <Select
        label={t("role")}
        value={value ?? noRole}
        onChange={(role) => onChange(role === noRole ? null : role)}
        options={[
          { value: noRole, label: t("noRole") },
          ...(roles?.items ?? []).map((r) => ({ value: r.slug, label: roleName(r.slug, r.name) })),
        ]}
      />
    </Field>
  );
}

function NewGroup({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const t = useTranslations("groups");
  const common = useTranslations("common");
  const [role, setRole] = useState<string | null>(null);
  const create = useChange(contract.groups.create, {
    onDone: ({ id }) => {
      onClose();
      onMade(id);
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    create.mutate({ body: { name: String(new FormData(event.currentTarget).get("name")), role } });
  };
  return (
    <Drawer open onClose={onClose} title={t("new")} description={t("emptyText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")}>
          <Input name="name" required maxLength={100} autoFocus />
        </Field>
        <Advanced>
          <RoleField value={role} onChange={setRole} />
        </Advanced>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

function GroupDrawer({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useTranslations("groups");
  const common = useTranslations("common");
  const text = useErrorText();
  const { can } = useSession();
  const manage = can("groups.manage") && !group.managedBy;
  const { rows, error, retry, ...list } = usePages(contract.groups.members, { group: group.id });
  const members = rows as Member[];
  const choices = usePrincipals(["user", "machine"]).filter((c) => !members.some((m) => m.id === c.id));
  const [who, setWho] = useState<Principal | null>(null);
  const add = useChange(contract.groups.add, { onDone: () => setWho(null) });
  const remove = useChange(contract.groups.remove);
  const update = useChange(contract.groups.update);
  return (
    <Drawer open wide onClose={onClose} title={group.name}>
      <div className="grid gap-4">
        {group.managedBy && <Notice>{t("managedText")}</Notice>}
        {can("groups.manage") && (
          <Advanced used={!!group.role}>
            <RoleField value={group.role} onChange={(role) => update.mutate({ group: group.id, body: { role } })} />
          </Advanced>
        )}
        {manage && (
          <div className="flex items-end gap-2">
            <Field label={t("add")} className="grow">
              <PrincipalSelect label={t("add")} choices={choices} value={who} onChange={setWho} />
            </Field>
            <Button
              look="primary"
              disabled={!who}
              busy={add.isPending}
              onClick={() =>
                who && who.kind !== "group" && add.mutate({ group: group.id, body: { kind: who.kind, id: who.id } })
              }
            >
              {common("add")}
            </Button>
          </div>
        )}
        <Table<Member>
          label={t("members")}
          rows={members}
          rowKey={(row) => row.id}
          {...list}
          error={error && !rows.length ? text(error) : undefined}
          onRetry={retry}
          empty={<p className="py-6 text-center text-muted">{t("nobody")}</p>}
          columns={[
            {
              key: "name",
              title: common("name"),
              className: "w-full",
              cell: (row) => (
                <div className="grid">
                  <span className="font-medium">{row.name}</span>
                  {row.email && (
                    <span dir="ltr" className="justify-self-start text-[13px] text-muted">
                      {row.email}
                    </span>
                  )}
                </div>
              ),
            },
            ...(manage
              ? [
                  {
                    key: "actions",
                    title: <span className="sr-only">{common("more")}</span>,
                    end: true,
                    cell: (row: Member) => (
                      <IconButton
                        label={t("takeOut", { name: row.name })}
                        icon={<UserMinus className="size-4" />}
                        onClick={() => remove.mutate({ group: group.id, kind: row.kind, principal: row.id })}
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
    </Drawer>
  );
}

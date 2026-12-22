"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Empty } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRoleName } from "@/lib/words";
import { type Rule, RulesEditor } from "./rules";

type Role = Answer<typeof contract.organizations.roles>["items"][number];

export function Roles() {
  const t = useTranslations("roles");
  const text = useErrorText();
  const roleName = useRoleName();
  const { can } = useSession();
  const { data, error, isPending, refetch } = useApi(contract.organizations.roles);
  const [open, setOpen] = useState<Role | "new">();
  const remove = useChange(contract.organizations.deleteRole);
  return (
    <>
      {can("roles.manage") && (
        <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
          {t("new")}
        </Button>
      )}
      <Table<Role>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => `${row.scope}/${row.slug}`}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={<Empty title={t("title")} />}
        columns={[
          {
            key: "name",
            title: t("name"),
            className: "w-full",
            cell: (row) => (
              <div className="grid justify-items-start">
                <button
                  type="button"
                  className="text-start font-medium underline-offset-4 hover:underline"
                  onClick={() => setOpen(row)}
                >
                  {row.builtIn ? roleName(row.slug, row.name) : row.name}
                </button>
                {!row.builtIn && row.description && <span className="text-[13px] text-muted">{row.description}</span>}
              </div>
            ),
          },
          {
            key: "scope",
            title: t("scope"),
            cell: (row) => <Badge>{t(`scopes.${row.scope}`)}</Badge>,
          },
          {
            key: "kind",
            title: "",
            end: true,
            cell: (row) =>
              row.builtIn ? (
                <Badge>{t("fixed")}</Badge>
              ) : (
                can("roles.manage") && (
                  <IconButton
                    label={t("delete", { name: row.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => remove.mutate({ role: row.id! })}
                  />
                )
              ),
          },
        ]}
      />
      {open && <RoleDialog role={open === "new" ? null : open} onClose={() => setOpen(undefined)} />}
    </>
  );
}

function RoleDialog({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const t = useTranslations("roles");
  const common = useTranslations("common");
  const roleName = useRoleName();
  const { can } = useSession();
  const [scope, setScope] = useState<Role["scope"]>(role?.scope ?? "project");
  const [rules, setRules] = useState<Rule[]>(role?.rules ?? [{ effect: "allow", actions: [] }]);
  const create = useChange(contract.organizations.createRole, { onDone: onClose });
  const update = useChange(contract.organizations.updateRole, { onDone: onClose });
  const mine = !role?.builtIn && can("roles.manage");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name = "", description = "" } = Object.fromEntries(new FormData(event.currentTarget)) as Record<
      string,
      string
    >;
    const wanted = rules.filter((r) => r.actions.length);
    if (role?.id) return update.mutate({ role: role.id, body: { name, description, rules: wanted } });
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || `role-${crypto.randomUUID().slice(0, 6)}`;
    create.mutate({ body: { scope, slug, name, description, rules: wanted } });
  };
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={role ? (role.builtIn ? roleName(role.slug) : role.name) : t("new")}
      description={role?.builtIn ? t("fixedText") : t("text")}
    >
      <form onSubmit={submit} className="grid gap-4">
        {!role?.builtIn && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={common("name")}>
              <Input name="name" defaultValue={role?.name} required maxLength={100} />
            </Field>
            {!role && (
              <Field label={t("scope")}>
                <Select
                  label={t("scope")}
                  value={scope}
                  onChange={(next) => {
                    setScope(next);
                    setRules([{ effect: "allow", actions: [] }]);
                  }}
                  options={[
                    { value: "project", label: t("scopes.project") },
                    { value: "organization", label: t("scopes.organization") },
                  ]}
                />
              </Field>
            )}
            <Field label={t("description")} className="sm:col-span-2">
              <Input name="description" defaultValue={role?.description} maxLength={300} />
            </Field>
          </div>
        )}
        <fieldset disabled={!mine} className="contents">
          <div inert={!mine}>
            <RulesEditor scope={scope} rules={rules} onChange={setRules} />
          </div>
        </fieldset>
        <DialogActions onCancel={onClose}>
          {mine && (
            <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
              {common("save")}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}

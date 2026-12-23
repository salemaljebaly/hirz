"use client";
import { type Answer, contract } from "@hirz/contracts";
import { UserMinus, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { Policies } from "@/components/access/policies";
import { type Principal, PrincipalSelect, usePrincipals } from "@/components/people/principals";
import { type Rule, RulesEditor } from "@/components/people/rules";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { useView } from "@/lib/use-view";
import { useRoleName } from "@/lib/words";

type Grant = Answer<typeof contract.projects.access>["items"][number];

export default function AccessPage() {
  const t = useTranslations("access");
  const project = useProject();
  const [view, setView] = useView<"access" | "policies">("access");
  const { data: policies } = useApi(
    contract.policies.list,
    { project: project.slug },
    { enabled: project.can("policies.read") },
  );
  const [advanced] = useAdvanced();
  if (!project.can("policies.read") || !(advanced || policies?.items.length)) return <Access />;
  const tabs = (
    <Tabs
      label={t("title")}
      value={view}
      onChange={setView}
      tabs={[
        { value: "access", title: t("title") },
        { value: "policies", title: t("policies") },
      ]}
    />
  );
  if (view === "access") return <Access tabs={tabs} />;
  return (
    <Page title={t("title")} description={t("policiesText")}>
      {tabs}
      <Policies />
    </Page>
  );
}

function Access({ tabs }: { tabs?: ReactNode }) {
  const t = useTranslations("access");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const roleName = useRoleName();
  const { ago, full } = useDates();
  const { data, error, isPending, refetch } = useApi(contract.projects.access, {
    project: project.slug,
  });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Grant>();
  const revoke = useChange(contract.projects.revoke, { onDone: () => setRemoving(undefined) });
  const manage = project.can("access.manage");
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        manage && (
          <Button look="primary" icon={<UserPlus className="size-4" />} onClick={() => setAdding(true)}>
            {t("give")}
          </Button>
        )
      }
    >
      {tabs}
      <Table<Grant>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={<Empty title={t("empty")} />}
        columns={[
          {
            key: "who",
            title: t("who"),
            className: "w-full",
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {row.principal.name}
                <Badge>{t(`kinds.${row.principal.kind}`)}</Badge>
              </span>
            ),
          },
          {
            key: "role",
            title: t("role"),
            className: "whitespace-nowrap",
            cell: (row) => (row.role ? roleName(row.role) : <Badge tone="info">{t("extra")}</Badge>),
          },
          {
            key: "until",
            title: t("until"),
            className: "whitespace-nowrap text-muted",
            cell: (row) =>
              row.expiresAt ? (
                <time dateTime={row.expiresAt} title={full(row.expiresAt)}>
                  {ago(row.expiresAt)}
                </time>
              ) : (
                t("forEver")
              ),
          },
          {
            key: "reason",
            title: t("reason"),
            className: "text-muted",
            cell: (row) => row.reason || "–",
          },
          ...(manage
            ? [
                {
                  key: "actions",
                  title: <span className="sr-only">{common("more")}</span>,
                  end: true,
                  cell: (row: Grant) => (
                    <IconButton
                      label={t("takeFrom", { name: row.principal.name })}
                      icon={<UserMinus className="size-4" />}
                      onClick={() => setRemoving(row)}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      <MoreOptions what={t("morePage")} />
      {adding && <Give onClose={() => setAdding(false)} />}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("take")}
          description={t("takeText", { name: removing.principal.name })}
          action={t("take")}
          busy={revoke.isPending}
          onConfirm={() => revoke.mutate({ project: project.slug, grant: removing.id })}
        />
      )}
    </Page>
  );
}

const durations = { ever: 0, hour: 1, day: 24, week: 168, month: 720 };

function Give({ onClose }: { onClose: () => void }) {
  const t = useTranslations("access");
  const common = useTranslations("common");
  const project = useProject();
  const roleName = useRoleName();
  const choices = usePrincipals(["user", "group", "machine"]);
  const { data: roles } = useApi(contract.organizations.roles, { query: { scope: "project" } });
  const [person, setPerson] = useState<Principal | null>(null);
  const [rules, setRules] = useState<Rule[]>();
  const [role, setRole] = useState("developer");
  const [duration, setDuration] = useState<keyof typeof durations>("ever");
  const grant = useChange(contract.projects.grant, { onDone: onClose });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!person) return;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    const hours = durations[duration];
    grant.mutate({
      project: project.slug,
      body: {
        principal: person,
        ...(rules ? { rules: rules.filter((rule) => rule.actions.length) } : { role }),
        reason,
        ...(hours && { expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString() }),
      },
    });
  };
  return (
    <Drawer open wide={!!rules} onClose={onClose} title={t("give")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={t("who")}>
          <PrincipalSelect label={t("who")} choices={choices} value={person} onChange={setPerson} />
        </Field>
        <Advanced>
          <Checkbox
            label={t("extraInstead")}
            checked={!!rules}
            onCheckedChange={(on) => setRules(on ? [{ effect: "allow", actions: [] }] : undefined)}
          />
        </Advanced>
        {rules ? (
          <RulesEditor scope="project" rules={rules} onChange={setRules} />
        ) : (
          <Field
            label={t("role")}
            hint={
              roles?.items.find((r) => r.slug === role)?.builtIn
                ? t(`roleHints.${role as "admin"}`)
                : roles?.items.find((r) => r.slug === role)?.description
            }
          >
            <Select
              label={t("role")}
              value={role}
              onChange={setRole}
              options={(roles?.items ?? []).map((r) => ({
                value: r.slug,
                label: roleName(r.slug, r.name),
              }))}
            />
          </Field>
        )}
        <Advanced>
          <Field label={t("howLong")}>
            <Select
              label={t("howLong")}
              value={duration}
              onChange={setDuration}
              options={(Object.keys(durations) as (keyof typeof durations)[]).map((d) => ({
                value: d,
                label: t(`durations.${d}`),
              }))}
            />
          </Field>
          <Field label={t("reason")} optional={common("optional")}>
            <Input name="reason" maxLength={300} />
          </Field>
        </Advanced>
        <MoreOptions what={t("moreWhat")} />
        <DialogActions onCancel={onClose}>
          <Button
            type="submit"
            look="primary"
            disabled={!person || rules?.every((rule) => !rule.actions.length)}
            busy={grant.isPending}
          >
            {t("give")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

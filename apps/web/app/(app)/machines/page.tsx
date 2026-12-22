"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Cpu, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useDeferredValue, useState } from "react";
import { useKindName } from "@/components/machines/kinds";
import { SharedSettings } from "@/components/machines/shared-settings";
import { AttributesField, readAttributes } from "@/components/ui/attributes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useView } from "@/lib/use-view";
import { useRoleName } from "@/lib/words";

type Machine = Answer<typeof contract.machines.list>["items"][number];

export default function MachinesPage() {
  const t = useTranslations("machines");
  const { can } = useSession();
  const [advanced] = useAdvanced();
  const [view, setView] = useView<"machines" | "shared">("machines");
  const [adding, setAdding] = useState(false);
  const { data: shared } = useApi(contract.machineTemplates.list);
  const withShared = advanced || !!shared?.items.length;
  const add = can("machines.manage") && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={add}>
      {withShared && (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={[
            { value: "machines", title: t("title") },
            { value: "shared", title: t("shared.title") },
          ]}
        />
      )}
      {view === "shared" && withShared ? <SharedSettings /> : <Machines />}
      <MoreOptions what={t("moreWhat")} />
      {adding && <NewMachine onClose={() => setAdding(false)} />}
    </Page>
  );
}

function Machines() {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const text = useErrorText();
  const kindName = useKindName();
  const { ago, full } = useDates();
  const [search, setSearch] = useState("");
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(contract.machines.list, { query: { search: wanted } });
  return (
    <>
      {(rows.length > 0 || !!search) && (
        <SearchBox value={search} onChange={setSearch} label={t("search")} className="sm:max-w-xs" />
      )}
      <Table<Machine>
        label={t("title")}
        rows={rows as Machine[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={
          <Empty icon={<Cpu />} title={search ? t("nothing") : t("empty")}>
            {!search && t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-2">
                <Link href={`/machines/${row.id}`} className="font-medium underline-offset-4 hover:underline">
                  {row.name}
                </Link>
                {row.disabled && <Badge tone="bad">{t("disabled")}</Badge>}
              </span>
            ),
          },
          {
            key: "methods",
            title: t("signsIn"),
            className: "whitespace-nowrap",
            cell: (row) =>
              row.methods.length ? (
                row.methods.map(kindName).join(", ")
              ) : (
                <span className="text-muted">{t("noMethod")}</span>
              ),
          },
          {
            key: "used",
            title: t("lastUsed"),
            className: "whitespace-nowrap text-muted",
            cell: (row) =>
              row.lastUsedAt ? (
                <time dateTime={row.lastUsedAt} title={full(row.lastUsedAt)}>
                  {ago(row.lastUsedAt)}
                </time>
              ) : (
                common("never")
              ),
          },
        ]}
      />
    </>
  );
}

function NewMachine({ onClose }: { onClose: () => void }) {
  const t = useTranslations("machines");
  const common = useTranslations("common");
  const router = useRouter();
  const roleName = useRoleName();
  const { data: roles } = useApi(contract.organizations.roles, { query: { scope: "organization" } });
  const [role, setRole] = useState("none");
  const create = useChange(contract.machines.create, { onDone: ({ id }) => router.push(`/machines/${id}`) });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name = "", attributes = "" } = Object.fromEntries(new FormData(event.currentTarget)) as Record<
      string,
      string
    >;
    create.mutate({ body: { name, role, attributes: readAttributes(attributes) } });
  };
  return (
    <Dialog open onClose={onClose} title={t("new")} description={t("newText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")}>
          <Input name="name" required maxLength={100} placeholder={t("namePlaceholder")} autoFocus />
        </Field>
        <Advanced>
          <Field label={t("role")} hint={t("roleHint")}>
            <Select
              label={t("role")}
              value={role}
              onChange={setRole}
              options={(roles?.items ?? []).map((r) => ({ value: r.slug, label: roleName(r.slug, r.name) }))}
            />
          </Field>
          <AttributesField />
        </Advanced>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

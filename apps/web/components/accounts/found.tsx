"use client";
import { type AccountKind, type AccountSearchKind, type Answer, accountSearchKinds, contract } from "@hirz/contracts";
import { Plus, RefreshCw, ScanSearch, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { useConnections, WithConnection } from "@/components/connections/with-connection";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { Badge, Empty, Skeleton, type Tone } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { AccountForm, type AccountStart } from "./form";

type Search = Answer<typeof contract.accountSearches.list>["items"][number];
type Found = Answer<typeof contract.accountSearches.found>["items"][number];
const tones: Record<Search["state"], Tone> = { new: "info", looking: "info", done: "good", failing: "bad" };
/** Which kind of account it is, once somebody wants to open it from here. */
const kindOf: Record<AccountSearchKind, AccountKind> = {
  ...{ ldap: "windows-ad", ssh: "ssh", oracle: "oracledb" },
  ...{ postgresql: "postgresql", mysql: "mysql", mssql: "mssql", mongodb: "mongodb" },
};

/** Who has an account in a directory, a database or a server, and which of them nobody looks after here. */
export function FoundAccounts() {
  const t = useTranslations("accounts");
  const text = useErrorText();
  const project = useProject();
  const [chosen, setChosen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const { data, error } = useApi(
    contract.accountSearches.list,
    { project: project.slug },
    {
      refetchInterval: (now) =>
        now?.items.some(({ state }) => state === "new" || state === "looking") ? 2000 : 15_000,
    },
  );
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64 rounded-xl" />;
  const add = (
    <Button icon={<ScanSearch className="size-4" />} onClick={() => setAdding(true)}>
      {t("newSearch")}
    </Button>
  );
  const one = data.items.find(({ id }) => id === chosen) ?? data.items[0];
  return (
    <>
      {one ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {data.items.length > 1 ? (
              <Select
                label={t("search")}
                className="w-64"
                value={one.id}
                onChange={setChosen}
                options={data.items.map(({ id, name }) => ({ value: id, label: name }))}
              />
            ) : (
              <p className="max-w-prose text-muted">{t("foundText")}</p>
            )}
            {add}
          </div>
          <SearchCard one={one} />
          <FoundList key={one.id} search={one} />
        </>
      ) : (
        <Empty icon={<ScanSearch />} title={t("noSearch")} action={add}>
          {t("noSearchText")}
        </Empty>
      )}
      {adding && <NewSearch onClose={() => setAdding(false)} onDone={setChosen} />}
    </>
  );
}

function SearchCard({ one }: { one: Search }) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const project = useProject();
  const { ago } = useDates();
  const [removing, setRemoving] = useState(false);
  const run = useChange(contract.accountSearches.run);
  const remove = useChange(contract.accountSearches.delete, { onDone: () => setRemoving(false) });
  const looking = one.state === "new" || one.state === "looking";
  return (
    <RecordCard
      title={<bdi>{one.name}</bdi>}
      badges={<Badge tone={tones[one.state]}>{t(`searches.${one.state}`)}</Badge>}
      text={[
        t("foundCount", { count: one.found }),
        ...(one.strong ? [t("strongCount", { count: one.strong })] : []),
        ...(one.lastLookAt ? [t("looked", { when: ago(one.lastLookAt) })] : []),
        t("every", { count: one.days }),
      ].join(" · ")}
      actions={
        <>
          <IconButton
            label={t("lookAgain")}
            icon={<RefreshCw className="size-4" />}
            disabled={looking}
            onClick={() => run.mutate({ project: project.slug, search: one.id })}
          />
          <IconButton
            label={common("removeOne", { name: one.name })}
            icon={<Trash2 className="size-4" />}
            onClick={() => setRemoving(true)}
          />
        </>
      }
    >
      {one.problem && (
        <p className="text-[13px] text-bad">
          <bdi>{one.problem}</bdi>
        </p>
      )}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(false)}
          title={common("removeOne", { name: one.name })}
          description={t("removeSearch")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, search: one.id })}
        />
      )}
    </RecordCard>
  );
}

function FoundList({ search: one }: { search: Search }) {
  const t = useTranslations("accounts");
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [search, setSearch] = useState("");
  const [strong, setStrong] = useState(false);
  const [start, setStart] = useState<AccountStart>();
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(
    contract.accountSearches.found,
    {
      project: project.slug,
      search: one.id,
      query: { ...(wanted && { search: wanted }), ...(strong && { strong: "true" }) },
    },
    5000,
  );
  const kind = kindOf[one.connection.kind as AccountSearchKind];
  const add = (found: Found) => {
    const name = found.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    setStart({ kind, name: name.slice(0, 60), settings: { username: found.name } });
  };
  const looking = one.state === "new" || one.state === "looking";
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchBox value={search} onChange={setSearch} label={t("searchFound")} className="grow sm:max-w-xs" />
        <Checkbox label={t("onlyStrong")} checked={strong} onCheckedChange={(next) => setStrong(next === true)} />
      </div>
      <Table<Found>
        label={t("found")}
        rows={rows as Found[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={<Empty icon={<ScanSearch />} title={t(looking ? "searches.looking" : "nothing")} />}
        columns={[
          {
            key: "name",
            title: t("account"),
            className: "w-full",
            cell: (row) => (
              <span className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <bdi className="font-medium break-all">{row.name}</bdi>
                  {row.strong && <Badge tone="warn">{t("strong")}</Badge>}
                  {row.service && <Badge>{t("service")}</Badge>}
                  {!row.enabled && <Badge>{t("off")}</Badge>}
                  {row.goneAt && <Badge>{t("goneSince", { when: ago(row.goneAt) })}</Badge>}
                </span>
                {row.about && (
                  <bdi dir="ltr" className="text-start text-[13px] break-all text-muted">
                    {row.about}
                  </bdi>
                )}
              </span>
            ),
          },
          ...(["changedAt", "usedAt"] as const).map((key) => ({
            key,
            title: t(key),
            className: "whitespace-nowrap",
            cell: (row: Found) =>
              row[key] ? (
                <time className="text-muted" dateTime={row[key]} title={full(row[key])}>
                  {ago(row[key])}
                </time>
              ) : (
                <span className="text-faint">{t("unknown")}</span>
              ),
          })),
          {
            key: "here",
            title: <span className="sr-only">{t("here")}</span>,
            end: true,
            className: "whitespace-nowrap",
            cell: (row) =>
              row.account ? (
                <Badge tone="good">{t("here")}</Badge>
              ) : row.goneAt || !row.enabled ? null : (
                <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => add(row)}>
                  {t("addThis")}
                </Button>
              ),
          },
        ]}
      />
      {start && <AccountForm start={start} onClose={() => setStart(undefined)} />}
    </>
  );
}

function NewSearch({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const t = useTranslations("accounts");
  const project = useProject();
  const { items } = useConnections();
  const create = useChange(contract.accountSearches.create, {
    onDone: ({ id }) => {
      onDone(id);
      onClose();
    },
  });
  return (
    <Dialog open wide onClose={onClose} title={t("newSearch")} description={t("newSearchText")}>
      <WithConnection title={t("placeToSearch")} needed={[...accountSearchKinds]}>
        {({ connection, field, another }) => (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const { name = "" } = items?.find(({ id }) => id === connection) ?? {};
              create.mutate({ project: project.slug, body: { name, connection } });
            }}
          >
            {field}
            {another}
            <DialogActions onCancel={onClose}>
              <Button type="submit" look="primary" busy={create.isPending}>
                {t("searchNow")}
              </Button>
            </DialogActions>
          </form>
        )}
      </WithConnection>
    </Dialog>
  );
}

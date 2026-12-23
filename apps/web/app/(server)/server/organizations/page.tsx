"use client";
import { type Answer, contract, type PlanName, planNames, sizes } from "@hirz/contracts";
import { DoorClosed, DoorOpen, MoreHorizontal, PauseCircle, Plus, Scale } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useDeferredValue, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates, useNumbers } from "@/lib/format";

type Row = Answer<typeof contract.server.organizations>["items"][number];
const states = ["any", "open", "suspended", "closed"] as const;

export default function ServerOrganizationsPage() {
  const t = useTranslations("server.organizations");
  const plan = useTranslations("plan");
  const common = useTranslations("common");
  const text = useErrorText();
  const { data: session } = useApi(contract.organizations.session);
  const { day } = useDates();
  const { count } = useNumbers();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<(typeof states)[number]>("any");
  const [dialog, setDialog] = useState<{ kind: "suspend" | "close" | "plan"; row: Row } | "new">();
  const close = () => setDialog(undefined);
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(contract.server.organizations, {
    query: { search: wanted, ...(state !== "any" && { state }) },
  });
  const saved = {
    onDone: () => {
      say(common("saved"));
      close();
    },
  };
  const open = useChange(contract.server.openOrganization, saved);
  const suspend = useChange(contract.server.suspendOrganization, saved);
  const end = useChange(contract.server.closeOrganization, saved);
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setDialog("new")}>
          {t("new")}
        </Button>
      }
    >
      <div className="flex flex-wrap gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("search")} className="grow sm:max-w-xs" />
        <div className="w-44">
          <Select
            label={common("status")}
            value={state}
            onChange={setState}
            options={states.map((value) => ({ value, label: t(`states.${value}`) }))}
          />
        </div>
      </div>
      <Table<Row>
        label={t("title")}
        rows={rows as Row[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={<Empty title={t("none")} />}
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {row.name}
                  {row.state !== "open" && (
                    <Badge tone={row.state === "closed" ? "bad" : "warn"}>{t(`states.${row.state}`)}</Badge>
                  )}
                </span>
                <span className="text-[13px] text-muted">
                  {row.deletedAt
                    ? t("deletedOn", { date: day(row.deletedAt) })
                    : (row.reason ?? t("since", { date: day(row.createdAt) }))}
                </span>
              </div>
            ),
          },
          ...(session?.plans
            ? [{ key: "plan", title: t("plan"), cell: (row: Row) => row.plan && plan(`names.${row.plan}`) }]
            : []),
          { key: "members", title: t("members"), end: true, cell: (row) => count(row.members) },
          { key: "projects", title: t("projects"), end: true, cell: (row) => count(row.projects) },
          { key: "secrets", title: t("secrets"), end: true, cell: (row) => count(row.secrets) },
          {
            key: "actions",
            title: <span className="sr-only">{common("more")}</span>,
            end: true,
            cell: (row) => (
              <Menu
                trigger={
                  <IconButton
                    label={common("moreFor", { name: row.name })}
                    icon={<MoreHorizontal className="size-4" />}
                  />
                }
              >
                {row.state !== "open" && (
                  <MenuItem icon={<DoorOpen />} onSelect={() => open.mutate({ organization: row.id })}>
                    {t("open")}
                  </MenuItem>
                )}
                {row.state === "open" && (
                  <MenuItem icon={<PauseCircle />} onSelect={() => setDialog({ kind: "suspend", row })}>
                    {t("suspend")}
                  </MenuItem>
                )}
                {row.plan && row.state !== "closed" && (
                  <MenuItem icon={<Scale />} onSelect={() => setDialog({ kind: "plan", row })}>
                    {t("setPlan")}
                  </MenuItem>
                )}
                {row.state !== "closed" && (
                  <>
                    <MenuSeparator />
                    <MenuItem danger icon={<DoorClosed />} onSelect={() => setDialog({ kind: "close", row })}>
                      {t("close")}
                    </MenuItem>
                  </>
                )}
              </Menu>
            ),
          },
        ]}
      />
      {dialog === "new" && <NewOrganization onClose={close} />}
      {typeof dialog === "object" && dialog.kind === "plan" && <SetPlan row={dialog.row} onClose={close} />}
      {typeof dialog === "object" && dialog.kind === "suspend" && (
        <Dialog open onClose={close} title={t("suspend")} description={t("suspendText", { name: dialog.row.name })}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const reason = String(new FormData(event.currentTarget).get("reason"));
              suspend.mutate({ organization: dialog.row.id, body: { reason } });
            }}
          >
            <Field label={t("reason")} hint={t("reasonHint")}>
              <Input name="reason" required minLength={3} maxLength={300} autoFocus />
            </Field>
            <DialogActions onCancel={close}>
              <Button type="submit" look="danger" busy={suspend.isPending}>
                {t("suspend")}
              </Button>
            </DialogActions>
          </form>
        </Dialog>
      )}
      {typeof dialog === "object" && dialog.kind === "close" && (
        <Confirm
          open
          onClose={close}
          title={t("close")}
          description={t("closeText")}
          action={t("close")}
          type={dialog.row.name}
          busy={end.isPending}
          onConfirm={() => end.mutate({ organization: dialog.row.id, body: { name: dialog.row.name } })}
        />
      )}
    </Page>
  );
}

function SetPlan({ row, onClose }: { row: Row; onClose: () => void }) {
  const t = useTranslations("server.organizations");
  const words = useTranslations("plan");
  const common = useTranslations("common");
  const [plan, setPlan] = useState<PlanName>(row.plan!);
  const set = useChange(contract.server.setPlan, {
    onDone: () => {
      say(common("saved"));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const number = (name: string) => (form.get(name) ? Number(form.get(name)) : undefined);
    const price = number("price");
    set.mutate({
      organization: row.id,
      body: {
        plan,
        cents: price === undefined ? null : Math.round(price * 100),
        size: Object.fromEntries(sizes.flatMap((key) => (form.get(key) ? [[key, number(key)]] : []))),
      },
    });
  };
  return (
    <Dialog open onClose={onClose} title={t("setPlan")} description={t("setPlanText", { name: row.name })}>
      <form onSubmit={submit} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("plan")}>
            <Select
              label={t("plan")}
              value={plan}
              onChange={setPlan}
              options={planNames.map((value) => ({ value, label: words(`names.${value}`) }))}
            />
          </Field>
          <Field label={t("price")}>
            <Input name="price" type="number" min={0} step="0.01" dir="ltr" />
          </Field>
          {sizes.map((key) => (
            <Field key={key} label={words(`sizes.${key}`)}>
              <Input name={key} type="number" min={0} step={1} dir="ltr" />
            </Field>
          ))}
        </div>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={set.isPending}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function NewOrganization({ onClose }: { onClose: () => void }) {
  const t = useTranslations("server.organizations");
  const common = useTranslations("common");
  const make = useChange(contract.server.makeOrganization);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    make.mutate({
      body: {
        name: String(form.get("name")),
        owner: String(form.get("owner")),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
  };
  if (make.data)
    return (
      <Dialog
        open
        onClose={onClose}
        title={t("made", { name: make.data.organization.name })}
        description={t("madeText")}
      >
        <CopyBlock value={make.data.link} label={t("copyLink")} />
        <div className="mt-6 flex justify-end">
          <Button look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      </Dialog>
    );
  return (
    <Dialog open onClose={onClose} title={t("new")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")}>
          <Input name="name" required maxLength={100} autoFocus />
        </Field>
        <Field label={t("owner")} hint={t("ownerHint")}>
          <Input name="owner" type="email" required dir="ltr" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={make.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

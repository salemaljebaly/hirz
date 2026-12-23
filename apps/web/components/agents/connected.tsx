"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Bot, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { RightsFields, usualRights } from "@/components/agents/rights";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Empty } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";

type Agent = Answer<typeof contract.agents.list>["items"][number];

/** Programs that use the server itself, in the name of a person. */
export function Connected() {
  const t = useTranslations("agents");
  const text = useErrorText();
  const { ago } = useDates();
  const { data, error, isPending, refetch } = useApi(contract.agents.list);
  const revoke = useChange(contract.agents.revoke);
  const [connecting, setConnecting] = useState(false);
  const connect = (
    <Button look="primary" icon={<Bot className="size-4" />} onClick={() => setConnecting(true)}>
      {t("connect")}
    </Button>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted">{t("text")}</p>
        {!!data?.items.length && connect}
      </div>
      <Table<Agent>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={
          <Empty icon={<Bot />} title={t("emptyTitle")} action={connect}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: t("name"),
            className: "w-full min-w-44",
            cell: (row) => <span className="font-medium">{row.name}</span>,
          },
          {
            key: "rights",
            title: t("rights"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <span className="flex gap-1.5">
                <Badge tone={row.changes ? "info" : "neutral"}>{row.changes ? t("changes") : t("readOnly")}</Badge>
                <Badge tone={row.values ? "warn" : "good"}>{row.values ? t("values") : t("namesOnly")}</Badge>
              </span>
            ),
          },
          {
            key: "used",
            title: t("used"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => (row.lastUsedAt ? ago(row.lastUsedAt) : t("never")),
          },
          {
            key: "ends",
            title: t("ends"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => row.expiresAt && ago(row.expiresAt),
          },
          {
            key: "actions",
            title: "",
            cell: (row) => (
              <IconButton
                label={t("disconnect", { name: row.name })}
                icon={<Unplug className="size-4" />}
                onClick={() => revoke.mutate({ agent: row.id })}
              />
            ),
          },
        ]}
      />
      <Connect open={connecting} onClose={() => setConnecting(false)} />
    </div>
  );
}

function Connect({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations("agents");
  const common = useTranslations("common");
  const [way, setWay] = useState<"browser" | "token">("browser");
  const [rights, setRights] = useState(usualRights);
  const create = useChange(contract.agents.create);
  const address = typeof location === "undefined" ? "" : `${location.origin}/mcp`;
  const settings = (headers?: Record<string, string>) =>
    JSON.stringify({ mcpServers: { hirz: { type: "http", url: address, ...(headers && { headers }) } } }, null, 2);
  const close = () => {
    onClose();
    create.reset();
    setRights(usualRights);
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={create.data ? t("ready") : t("connect")}
      description={create.data ? t("readyText") : undefined}
    >
      {create.data ? (
        <>
          <CopyBlock value={settings({ Authorization: `Bearer ${create.data.token}` })} />
          <div className="mt-6 flex justify-end">
            <Button look="primary" onClick={close}>
              {common("done")}
            </Button>
          </div>
        </>
      ) : (
        <div className="grid gap-4">
          <Tabs
            label={t("connect")}
            value={way}
            onChange={setWay}
            tabs={[
              { value: "browser", title: t("byBrowser") },
              { value: "token", title: t("byToken") },
            ]}
          />
          {way === "browser" ? (
            <>
              <p className="text-muted">{t("byBrowserText")}</p>
              <CopyBlock value={settings()} />
            </>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                const name = String(new FormData(event.currentTarget).get("name"));
                create.mutate({ body: { name, ...rights } });
              }}
            >
              <p className="text-muted">{t("byTokenText")}</p>
              <Field label={common("name")}>
                <Input name="name" required maxLength={100} />
              </Field>
              <RightsFields value={rights} onChange={setRights} />
              <DialogActions onCancel={close}>
                <Button type="submit" look="primary" busy={create.isPending}>
                  {t("make")}
                </Button>
              </DialogActions>
            </form>
          )}
        </div>
      )}
    </Dialog>
  );
}

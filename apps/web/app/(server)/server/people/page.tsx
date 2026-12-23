"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Ban, LogOut, MoreHorizontal, ServerCog, UserCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty, Page } from "@/components/ui/parts";
import { SearchBox, Table } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { useDates, useNumbers } from "@/lib/format";

type Row = Answer<typeof contract.server.people>["items"][number];

export default function ServerPeoplePage() {
  const t = useTranslations("server.people");
  const common = useTranslations("common");
  const text = useErrorText();
  const { ago } = useDates();
  const { count } = useNumbers();
  const { data: session } = useApi(contract.organizations.session);
  const [search, setSearch] = useState("");
  const [asked, setAsked] = useState<{ kind: "block" | "administrator"; row: Row }>();
  const close = () => setAsked(undefined);
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(contract.server.people, { query: { search: wanted } });
  const saved = {
    onDone: () => {
      say(common("saved"));
      close();
    },
  };
  const update = useChange(contract.server.updatePerson, saved);
  const signOut = useChange(contract.server.signOutPerson, saved);
  return (
    <Page title={t("title")} description={t("text")}>
      <SearchBox value={search} onChange={setSearch} label={t("search")} className="sm:max-w-xs" />
      <Table<Row>
        label={t("title")}
        rows={rows as Row[]}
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
                  {row.administrator && <Badge>{t("administrator")}</Badge>}
                  {row.blocked && <Badge tone="bad">{t("blocked")}</Badge>}
                </span>
                <span dir="ltr" className="justify-self-start text-[13px] text-muted">
                  {row.email}
                </span>
              </div>
            ),
          },
          { key: "organizations", title: t("organizations"), end: true, cell: (row) => count(row.organizations) },
          {
            key: "seen",
            title: t("seen"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => (row.lastSeenAt ? ago(row.lastSeenAt) : common("never")),
          },
          {
            key: "actions",
            title: <span className="sr-only">{common("more")}</span>,
            end: true,
            cell: (row) =>
              row.id !== session?.actor.id && (
                <Menu
                  trigger={
                    <IconButton
                      label={common("moreFor", { name: row.name })}
                      icon={<MoreHorizontal className="size-4" />}
                    />
                  }
                >
                  {!row.blocked && (
                    <MenuItem
                      icon={<ServerCog />}
                      onSelect={() =>
                        row.administrator
                          ? update.mutate({ person: row.id, body: { administrator: false } })
                          : setAsked({ kind: "administrator", row })
                      }
                    >
                      {row.administrator ? t("takeAway") : t("letRun")}
                    </MenuItem>
                  )}
                  <MenuItem icon={<LogOut className="flip" />} onSelect={() => signOut.mutate({ person: row.id })}>
                    {t("signOut")}
                  </MenuItem>
                  {!row.administrator && (
                    <>
                      <MenuSeparator />
                      {row.blocked ? (
                        <MenuItem
                          icon={<UserCheck />}
                          onSelect={() => update.mutate({ person: row.id, body: { blocked: false } })}
                        >
                          {t("unblock")}
                        </MenuItem>
                      ) : (
                        <MenuItem danger icon={<Ban />} onSelect={() => setAsked({ kind: "block", row })}>
                          {t("block")}
                        </MenuItem>
                      )}
                    </>
                  )}
                </Menu>
              ),
          },
        ]}
      />
      {asked && (
        <Confirm
          open
          onClose={close}
          calm={asked.kind === "administrator"}
          title={asked.kind === "block" ? t("block") : t("letRun")}
          description={t(asked.kind === "block" ? "blockText" : "letRunText", { name: asked.row.name })}
          action={asked.kind === "block" ? t("block") : t("letRun")}
          busy={update.isPending}
          onConfirm={() =>
            update.mutate({
              person: asked.row.id,
              body: asked.kind === "block" ? { blocked: true } : { administrator: true },
            })
          }
        />
      )}
    </Page>
  );
}

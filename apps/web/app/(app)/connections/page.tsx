"use client";
import { connectionKinds, connectionTitles, contract } from "@hirz/contracts";
import { Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type Connection, ConnectService } from "@/components/connections/connect";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Letters } from "@/components/ui/gallery";
import { Badge, Empty, Notice, Page, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { SearchBox } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { apart } from "@/lib/text";

export default function ConnectionsPage() {
  const t = useTranslations("connections");
  const common = useTranslations("common");
  const text = useErrorText();
  const { ago } = useDates();
  const { can } = useSession();
  const manage = can("connections.manage");
  const { data, error, refetch } = useApi(contract.connections.list, {}, { refetchInterval: 30_000 });
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Connection | "new">();
  const [removing, setRemoving] = useState<Connection>();
  const check = useChange(contract.connections.check, {
    onDone: ({ name, failingSince }) => !failingSince && say(t("works", { name })),
  });
  const remove = useChange(contract.connections.delete, { onDone: () => setRemoving(undefined) });
  const wanted = search.trim().toLowerCase();
  const shown =
    data?.items.filter((one) => `${one.name} ${connectionTitles[one.kind]}`.toLowerCase().includes(wanted)) ?? [];
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!data?.items.length && add}>
      {error && !data ? (
        <Empty title={text(error)} action={<Button onClick={() => refetch()}>{common("tryAgain")}</Button>} />
      ) : !data ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : !data.items.length ? (
        <Empty icon={<Plug />} title={t("empty")} action={add}>
          {manage ? t("emptyText", { count: connectionKinds.length }) : t("emptyMember")}
        </Empty>
      ) : (
        <div className="grid gap-3">
          {data.items.length > 8 && (
            <SearchBox value={search} onChange={setSearch} label={t("search")} className="sm:max-w-xs" />
          )}
          {!shown.length && <Empty title={common("noMatch")} />}
          {shown.map((one) => (
            <RecordCard
              key={one.id}
              title={
                <>
                  <Letters of={connectionTitles[one.kind]} />
                  {one.name}
                </>
              }
              badges={
                <>
                  {one.name !== connectionTitles[one.kind] && <Badge>{connectionTitles[one.kind]}</Badge>}
                  <Badge tone={one.failingSince ? "bad" : "good"}>{t(one.failingSince ? "failing" : "working")}</Badge>
                  {one.projects && <Badge>{t("forProjects", { count: one.projects.length })}</Badge>}
                </>
              }
              text={[
                one.account && t("account", { name: one.account }),
                t("uses", { count: one.uses }),
                one.checkedAt && t("checked", { when: ago(one.checkedAt) }),
              ]
                .filter(Boolean)
                .map(apart)
                .join(" · ")}
              actions={
                manage && (
                  <>
                    <Button
                      size="sm"
                      icon={<RefreshCw className="size-3.5" />}
                      busy={check.isPending && check.variables?.connection === one.id}
                      onClick={() => check.mutate({ connection: one.id })}
                    >
                      {t("check")}
                    </Button>
                    <Button size="sm" onClick={() => setOpen(one)}>
                      {common("edit")}
                    </Button>
                    <IconButton
                      label={common("removeOne", { name: one.name })}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => setRemoving(one)}
                    />
                  </>
                )
              }
            >
              {one.failingSince && one.lastError && <Notice tone="bad">{one.lastError}</Notice>}
            </RecordCard>
          ))}
        </div>
      )}
      {open && <ConnectService current={open === "new" ? null : open} onClose={() => setOpen(undefined)} />}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={common("removeOne", { name: removing.name })}
          description={removing.uses ? t("inUse", { count: removing.uses }) : t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ connection: removing.id })}
        />
      )}
    </Page>
  );
}

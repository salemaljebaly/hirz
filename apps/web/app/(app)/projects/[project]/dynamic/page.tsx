"use client";
import { contract, dynamicKinds } from "@hirz/contracts";
import { Ellipsis, KeyRound, PencilLine, Plus, Timer, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { DynamicForm, type DynamicSecret } from "@/components/dynamic/form";
import { GetLease, TrustKey } from "@/components/dynamic/lease";
import { Leases } from "@/components/dynamic/leases";
import { Place } from "@/components/place-fields";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { useLasts } from "@/components/ui/duration";
import { Letters } from "@/components/ui/gallery";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { Tabs } from "@/components/ui/tabs";
import { say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useProject } from "@/lib/project";

type Open = { what: "edit" | "get" | "trust" | "remove"; secret: DynamicSecret } | { what: "new" };

export default function DynamicPage() {
  const t = useTranslations("dynamic");
  const project = useProject();
  const manage = project.can("dynamic.manage");
  const result = useApi(contract.dynamic.list, { project: project.slug }, { refetchInterval: 15_000 });
  const [tab, setTab] = useState<"secrets" | "leases">("secrets");
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const items = result.data?.items ?? [];
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  const done = (secret: DynamicSecret) => {
    say(t("works", { name: secret.name }));
    if (secret.publicKey) setOpen({ what: "trust", secret });
    else close();
  };
  return (
    <Page title={t("title")} description={t("text")} actions={!!items.length && add}>
      {!!items.length && (
        <Tabs
          label={t("title")}
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "secrets", title: t("title") },
            {
              value: "leases",
              title: (
                <>
                  {t("leases")}
                  <Badge>{items.reduce((sum, { active }) => sum + active, 0)}</Badge>
                </>
              ),
            },
          ]}
        />
      )}
      {tab === "leases" && items.length ? (
        <Leases />
      ) : (
        <Records
          result={result}
          icon={<Timer />}
          empty={t("empty")}
          emptyText={t("emptyText", { count: Object.keys(dynamicKinds).length })}
          action={add}
        >
          {(secret) => (
            <SecretCard key={secret.id} secret={secret} manage={manage} onOpen={(what) => setOpen({ what, secret })} />
          )}
        </Records>
      )}
      {open?.what === "new" && <DynamicForm onClose={close} onDone={done} />}
      {open?.what === "edit" && <DynamicForm current={open.secret} onClose={close} onDone={close} />}
      {open?.what === "get" && <GetLease secret={open.secret} onClose={close} />}
      {open?.what === "trust" && <TrustKey publicKey={open.secret.publicKey ?? ""} onClose={close} />}
      {open?.what === "remove" && <RemoveDynamic secret={open.secret} onClose={close} />}
    </Page>
  );
}

function SecretCard({
  secret,
  manage,
  onOpen,
}: {
  secret: DynamicSecret;
  manage: boolean;
  onOpen: (what: Exclude<Open["what"], "new">) => void;
}) {
  const t = useTranslations("dynamic");
  const common = useTranslations("common");
  const lasts = useLasts();
  const project = useProject();
  const { title } = dynamicKinds[secret.kind];
  return (
    <RecordCard
      title={
        <>
          <Letters of={title} />
          <bdi>{secret.name}</bdi>
        </>
      }
      badges={
        <>
          <Badge>{title}</Badge>
          {secret.active > 0 && <Badge tone="good">{t("active", { count: secret.active })}</Badge>}
        </>
      }
      text={
        <>
          <Place of={secret} />
          {secret.connection && (
            <>
              {" · "}
              <bdi>{secret.connection.name}</bdi>
            </>
          )}
          {` · ${t("lasts", { usual: lasts(secret.usual), longest: lasts(secret.longest) })}`}
        </>
      }
      actions={
        <>
          {project.can("dynamic.lease") && (
            <Button size="sm" icon={<KeyRound className="size-3.5" />} onClick={() => onOpen("get")}>
              {t("get")}
            </Button>
          )}
          {(manage || secret.publicKey) && (
            <Menu
              trigger={
                <IconButton label={common("moreFor", { name: secret.name })} icon={<Ellipsis className="size-4" />} />
              }
            >
              {secret.publicKey && (
                <MenuItem icon={<KeyRound />} onSelect={() => onOpen("trust")}>
                  {t("trust")}
                </MenuItem>
              )}
              {manage && (
                <>
                  <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
                    {common("edit")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                    {common("remove")}
                  </MenuItem>
                </>
              )}
            </Menu>
          )}
        </>
      }
    />
  );
}

function RemoveDynamic({ secret, onClose }: { secret: DynamicSecret; onClose: () => void }) {
  const t = useTranslations("dynamic");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.dynamic.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: secret.name })}
      description={t("removeText", { count: secret.active })}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, dynamic: secret.id })}
    />
  );
}

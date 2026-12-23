"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Ellipsis, KeyRound, Network, PencilLine, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { GatewayForm, StartGateway } from "@/components/gateways/form";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Code, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { apart } from "@/lib/text";

type Gateway = Answer<typeof contract.gateways.list>["items"][number];
type Open =
  { what: "edit" | "token" | "remove"; gateway: Gateway } | { what: "new" } | { what: "start"; token: string };

export default function GatewaysPage() {
  const t = useTranslations("gateways");
  const common = useTranslations("common");
  const { ago } = useDates();
  const { can } = useSession();
  const manage = can("gateways.manage");
  const result = useApi(contract.gateways.list, {}, { refetchInterval: 5000 });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const start = ({ token }: { token: string }) => setOpen({ what: "start", token });
  const remove = useChange(contract.gateways.delete, { onDone: close });
  const renew = useChange(contract.gateways.newToken, { onDone: start });
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("new")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!result.data?.items.length && add}>
      <Records result={result} icon={<Network />} empty={t("empty")} emptyText={t("emptyText")} action={add}>
        {(gateway) => {
          const never = !gateway.seenAt;
          return (
            <RecordCard
              key={gateway.id}
              title={gateway.name}
              badges={
                <Badge tone={gateway.online ? "good" : never ? "neutral" : "bad"}>
                  {t(gateway.online ? "online" : never ? "never" : "offline")}
                </Badge>
              }
              text={[
                t("uses", { count: gateway.uses }),
                !gateway.online && gateway.seenAt && t("seen", { when: ago(gateway.seenAt) }),
                t("token", { hint: gateway.hint }),
              ]
                .filter(Boolean)
                .map(apart)
                .join(" · ")}
              actions={
                manage && (
                  <Menu
                    trigger={
                      <IconButton
                        label={common("moreFor", { name: gateway.name })}
                        icon={<Ellipsis className="size-4" />}
                      />
                    }
                  >
                    <MenuItem icon={<PencilLine />} onSelect={() => setOpen({ what: "edit", gateway })}>
                      {t("rename")}
                    </MenuItem>
                    <MenuItem icon={<KeyRound />} onSelect={() => setOpen({ what: "token", gateway })}>
                      {t("newToken")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem danger icon={<Trash2 />} onSelect={() => setOpen({ what: "remove", gateway })}>
                      {common("remove")}
                    </MenuItem>
                  </Menu>
                )
              }
            >
              {gateway.instances.length > 0 && (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {gateway.instances.map((one) => (
                    <li key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
                      <span
                        aria-hidden
                        className={`size-2 rounded-full ${one.online ? "bg-good" : "bg-line-strong"}`}
                      />
                      <Code>{one.name}</Code>
                      <span className="text-muted">
                        {one.online ? t("since", { when: ago(one.connectedAt) }) : t("seen", { when: ago(one.seenAt) })}
                      </span>
                      <bdi className="ms-auto text-muted">
                        {[one.address, one.version].filter(Boolean).map(apart).join(" · ")}
                      </bdi>
                    </li>
                  ))}
                </ul>
              )}
            </RecordCard>
          );
        }}
      </Records>
      {open?.what === "new" && <GatewayForm onClose={close} onMade={start} />}
      {open?.what === "edit" && <GatewayForm current={open.gateway} onClose={close} />}
      {open?.what === "start" && <StartGateway token={open.token} onClose={close} />}
      {open?.what === "token" && (
        <Confirm
          open
          onClose={close}
          title={t("newTokenTitle", { name: open.gateway.name })}
          description={t("newTokenText")}
          action={t("newToken")}
          busy={renew.isPending}
          onConfirm={() => renew.mutate({ gateway: open.gateway.id })}
        />
      )}
      {open?.what === "remove" && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.gateway.name })}
          description={open.gateway.uses ? t("inUse", { count: open.gateway.uses }) : t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ gateway: open.gateway.id })}
        />
      )}
    </Page>
  );
}

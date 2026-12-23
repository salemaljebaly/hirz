"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Ellipsis, KeyRound, Plus, Trash2, Waypoints } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Code } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";

type Proxy = Answer<typeof contract.proxies.list>["items"][number];
type Open = { what: "new" } | { what: "start"; token: string } | { what: "token" | "remove"; proxy: Proxy };

/** Proxies of this organisation that run somewhere else, close to its agents. */
export function Proxies() {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const { ago } = useDates();
  const result = useApi(contract.proxies.list, {}, { refetchInterval: 5000 });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const start = ({ token }: { token: string }) => setOpen({ what: "start", token });
  const create = useChange(contract.proxies.create, { onDone: start });
  const renew = useChange(contract.proxies.newToken, { onDone: start });
  const remove = useChange(contract.proxies.delete, { onDone: close });
  const add = (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t("newProxy")}
    </Button>
  );
  const settings = (token: string) => `HIRZ_URL=${location.origin} \\\n  -e HIRZ_PROXY_TOKEN=${token}`;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted">{t("proxiesText")}</p>
        {!!result.data?.items.length && add}
      </div>
      <Records result={result} icon={<Waypoints />} empty={t("noProxies")} emptyText={t("noProxiesText")} action={add}>
        {(proxy) => (
          <RecordCard
            key={proxy.id}
            title={proxy.name}
            badges={
              <Badge tone={proxy.online ? "good" : proxy.seenAt ? "bad" : "neutral"}>
                {t(proxy.online ? "online" : proxy.seenAt ? "offline" : "neverSeen")}
              </Badge>
            }
            text={
              <>
                {proxy.address && (
                  <>
                    <Code>{proxy.address}</Code>
                    {" · "}
                  </>
                )}
                {!proxy.online && proxy.seenAt && `${t("seen", { when: ago(proxy.seenAt) })} · `}
                {t("tokenHint", { hint: proxy.hint })}
              </>
            }
            actions={
              <Menu
                trigger={
                  <IconButton label={common("moreFor", { name: proxy.name })} icon={<Ellipsis className="size-4" />} />
                }
              >
                <MenuItem icon={<KeyRound />} onSelect={() => setOpen({ what: "token", proxy })}>
                  {t("newToken")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem danger icon={<Trash2 />} onSelect={() => setOpen({ what: "remove", proxy })}>
                  {common("remove")}
                </MenuItem>
              </Menu>
            }
          />
        )}
      </Records>
      {open?.what === "new" && (
        <Dialog open onClose={close} title={t("newProxy")} description={t("newProxyText")}>
          <form
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              create.mutate({ body: { name: String(new FormData(event.currentTarget).get("name")) } });
            }}
          >
            <Field label={common("name")}>
              <Input name="name" required maxLength={100} />
            </Field>
            <DialogActions onCancel={close}>
              <Button type="submit" look="primary" busy={create.isPending}>
                {common("create")}
              </Button>
            </DialogActions>
          </form>
        </Dialog>
      )}
      {open?.what === "start" && (
        <Dialog open wide onClose={close} title={t("startProxy")} description={t("startProxyText")}>
          <CopyBlock
            value={`docker run -d --restart unless-stopped --name hirz-proxy -p 4180:4180 \\\n  -v hirz-proxy:/data -e ${settings(open.token)} \\\n  hirz/cli proxy --folder /data`}
          />
          <p className="mt-4 text-muted">{t("startProxyMore")}</p>
          <div className="mt-6 flex justify-end">
            <Button look="primary" onClick={close}>
              {common("done")}
            </Button>
          </div>
        </Dialog>
      )}
      {open?.what === "token" && (
        <Confirm
          open
          onClose={close}
          title={t("newTokenFor", { name: open.proxy.name })}
          description={t("newTokenText")}
          action={t("newToken")}
          busy={renew.isPending}
          onConfirm={() => renew.mutate({ proxy: open.proxy.id })}
        />
      )}
      {open?.what === "remove" && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.proxy.name })}
          description={t("removeProxyText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ proxy: open.proxy.id })}
        />
      )}
    </div>
  );
}

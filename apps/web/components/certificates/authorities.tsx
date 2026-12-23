"use client";
import { type Answer, certificateServiceFacts, contract } from "@hirz/contracts";
import {
  Ban,
  Download,
  Ellipsis,
  FileUp,
  Globe,
  Landmark,
  ListChecks,
  PencilLine,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Toggle } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Code, Empty, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Tabs } from "@/components/ui/tabs";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { saveFile } from "@/lib/save-file";
import { apart } from "@/lib/text";
import { Alerts } from "./alerts";
import { BringAuthority, InstallCertificate, NewAuthority } from "./authority-form";
import { type Authority, fileOf, type Profile } from "./parts";
import { ProfileForm } from "./profile-form";
import { ServiceAuthority } from "./service-form";

type AuthorityAsk = "service" | "trust" | "renew" | "off" | "revoke" | "remove" | "install";
type Open =
  | { what: AuthorityAsk; authority: Authority }
  | { what: "edit" | "forget"; profile: Profile }
  | { what: "authority" | "bring" | "other" | "profile" };

export function Authorities({
  authorities,
  profiles,
  onStart,
  onConnect,
}: {
  authorities: Authority[];
  profiles: Profile[];
  onStart: () => void;
  onConnect: () => void;
}) {
  const t = useTranslations("certificates");
  const project = useProject();
  const manage = project.can("certificates.manage");
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  // Everybody comes right after the one that signed them.
  const inOrder = (parent: string | undefined): Authority[] =>
    authorities.filter((one) => one.parent?.id === parent).flatMap((one) => [one, ...inOrder(one.id)]);
  if (!authorities.length)
    return (
      <Empty
        icon={<Landmark />}
        title={t("noAuthority")}
        action={
          manage && (
            <div className="flex flex-wrap justify-center gap-2">
              <Button look="primary" onClick={onStart}>
                {t("start")}
              </Button>
              <Button icon={<Globe className="size-4" />} onClick={onConnect}>
                {t("services.add")}
              </Button>
            </div>
          )
        }
      >
        {t("noAuthorityText")}
      </Empty>
    );
  return (
    <>
      <div className="grid gap-3">
        {inOrder(undefined).map((one) => (
          <AuthorityCard key={one.id} of={one} manage={manage} onOpen={(what) => setOpen({ what, authority: one })} />
        ))}
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button icon={<Globe className="size-4" />} onClick={() => setOpen({ what: "other" })}>
              {t("services.add")}
            </Button>
            <Advanced>
              <Button icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "authority" })}>
                {t("newAuthority")}
              </Button>
              <Button icon={<FileUp className="size-4" />} onClick={() => setOpen({ what: "bring" })}>
                {t("bringAuthority")}
              </Button>
            </Advanced>
          </div>
        )}
        <MoreOptions what={t("moreAuthorities")} />
      </div>
      <section className="grid gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <h2 className="font-semibold">{t("rules")}</h2>
            <p className="max-w-prose text-muted">{t("rulesText")}</p>
          </div>
          {manage && (
            <Button icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "profile" })}>
              {t("newRule")}
            </Button>
          )}
        </div>
        {profiles.map((one) => (
          <ProfileCard key={one.id} of={one} manage={manage} onOpen={(what) => setOpen({ what, profile: one })} />
        ))}
      </section>
      <Alerts />
      {open && "authority" in open && (
        <>
          {open.what === "service" && <ServiceAuthority current={open.authority} onClose={close} />}
          {open.what === "trust" && <Trust of={open.authority} onClose={close} />}
          {open.what === "renew" && <Renew of={open.authority} onClose={close} />}
          {open.what === "install" && <InstallCertificate of={open.authority} onClose={close} />}
          {(open.what === "off" || open.what === "remove" || open.what === "revoke") && (
            <Sure what={open.what} of={open.authority} onClose={close} />
          )}
        </>
      )}
      {open?.what === "authority" && <NewAuthority authorities={authorities} onClose={close} />}
      {open?.what === "other" && <ServiceAuthority onClose={close} />}
      {open?.what === "bring" && <BringAuthority onClose={close} />}
      {open?.what === "profile" && <ProfileForm authorities={authorities} onClose={close} />}
      {open?.what === "edit" && <ProfileForm current={open.profile} authorities={authorities} onClose={close} />}
      {open?.what === "forget" && <Forget of={open.profile} onClose={close} />}
    </>
  );
}

function AuthorityCard({
  of: one,
  manage,
  onOpen,
}: {
  of: Authority;
  manage: boolean;
  onOpen: (what: AuthorityAsk) => void;
}) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const project = useProject();
  const { ago } = useDates();
  const update = useChange(contract.authorities.update);
  return (
    <RecordCard
      title={
        <>
          <Landmark className="size-4 text-muted" aria-hidden />
          <bdi>{one.name}</bdi>
        </>
      }
      badges={
        <>
          <Badge>{one.service ? certificateServiceFacts(one.service.kind).title : t(`kinds.${one.kind}`)}</Badge>
          {one.state !== "on" && <Badge tone="warn">{t(`authorityStates.${one.state}`)}</Badge>}
        </>
      }
      text={
        <>
          {one.parent && `${t("signedBy", { name: apart(one.parent.name) })} · `}
          {one.kind !== "root" && `${t("signed", { count: one.certificates })} · `}
          {one.endsAt && t("endsWhen", { when: ago(one.endsAt) })}
          {one.service && t("services.over", { name: apart(one.service.connection.name) })}
          {one.service?.dns && ` · ${t("services.dnsOver", { name: apart(one.service.dns.name) })}`}
          {one.nextRenewalAt && ` · ${t("renewsItself")}`}
        </>
      }
      actions={
        <>
          {one.state === "waiting" && manage && (
            <Button size="sm" look="primary" onClick={() => onOpen("install")}>
              {t("install")}
            </Button>
          )}
          {one.state !== "waiting" && !one.service && (
            <Button size="sm" icon={<ShieldCheck className="size-3.5" />} onClick={() => onOpen("trust")}>
              {t("trust")}
            </Button>
          )}
          {manage && (
            <Menu
              trigger={
                <IconButton label={common("moreFor", { name: one.name })} icon={<Ellipsis className="size-4" />} />
              }
            >
              {one.service && (
                <MenuItem icon={<PencilLine />} onSelect={() => onOpen("service")}>
                  {common("edit")}
                </MenuItem>
              )}
              {one.state !== "waiting" && !one.service && (
                <MenuItem icon={<RefreshCw />} onSelect={() => onOpen("renew")}>
                  {t("renew")}
                </MenuItem>
              )}
              {one.kind === "outside" && one.state !== "waiting" && (
                <MenuItem icon={<FileUp />} onSelect={() => onOpen("install")}>
                  {t("install")}
                </MenuItem>
              )}
              <MenuItem
                icon={<Power />}
                onSelect={() =>
                  one.state === "off"
                    ? update.mutate({ project: project.slug, authority: one.id, body: { state: "on" } })
                    : onOpen("off")
                }
              >
                {t(one.state === "off" ? "turnOn" : "turnOff")}
              </MenuItem>
              {one.kind === "intermediate" && (
                <MenuItem icon={<Ban />} onSelect={() => onOpen("revoke")}>
                  {t("revoke")}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                {common("remove")}
              </MenuItem>
            </Menu>
          )}
        </>
      }
    >
      {(one.problem || one.permitted.length > 0) && (
        <div className="grid gap-1 text-[13px] text-muted">
          {one.problem && <p className="text-warn">{one.problem}</p>}
          {one.permitted.length > 0 && (
            <p>
              {t("onlyFor")} <Code className="break-all">{one.permitted.join(", ")}</Code>
            </p>
          )}
        </div>
      )}
    </RecordCard>
  );
}

function ProfileCard({
  of: one,
  manage,
  onOpen,
}: {
  of: Profile;
  manage: boolean;
  onOpen: (what: "edit" | "forget") => void;
}) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  return (
    <RecordCard
      title={
        <>
          <ListChecks className="size-4 text-muted" aria-hidden />
          <bdi>{one.name}</bdi>
        </>
      }
      badges={one.steps.length > 0 && <Badge tone="info">{t("needsYes")}</Badge>}
      text={
        <>
          {t("signedBy", { name: apart(one.authority.name) })}
          {` · ${t("forDays", { days: one.days })}`}
          {one.permitted.length > 0 ? (
            <>
              {` · ${t("onlyFor")} `}
              <Code className="break-all">{one.permitted.join(", ")}</Code>
            </>
          ) : (
            ` · ${t("anyName")}`
          )}
        </>
      }
      actions={
        manage && (
          <Menu
            trigger={
              <IconButton label={common("moreFor", { name: one.name })} icon={<Ellipsis className="size-4" />} />
            }
          >
            <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
              {common("edit")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("forget")}>
              {common("remove")}
            </MenuItem>
          </Menu>
        )
      }
    >
      {one.description && (
        <p className="text-[13px] text-muted">
          <bdi>{one.description}</bdi>
        </p>
      )}
    </RecordCard>
  );
}

const systems = ["linux", "mac", "windows"] as const;
/** What a computer needs so that it accepts everything from here: only the root, and one command. */
function Trust({ of: one, onClose }: { of: Authority; onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const project = useProject();
  const [system, setSystem] = useState<(typeof systems)[number]>("linux");
  const { data } = useApi(contract.authorities.get, { project: project.slug, authority: one.id });
  const now = data?.versions.find(({ version }) => version === data.version);
  const file = `${fileOf(one.parent ? "root" : one.name)}.crt`;
  const commands = {
    linux: `sudo cp ${file} /usr/local/share/ca-certificates/\nsudo update-ca-certificates`,
    mac: `sudo security add-trusted-cert -d -r trustRoot \\\n  -k /Library/Keychains/System.keychain ${file}`,
    windows: `Import-Certificate -FilePath ${file} -CertStoreLocation Cert:\\LocalMachine\\Root`,
  };
  return (
    <Drawer open wide onClose={onClose} title={t("trust")} description={t("trustText")}>
      {!now ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : (
        <div className="grid gap-4">
          <Button
            look="primary"
            className="justify-self-start"
            icon={<Download className="size-4" />}
            onClick={() => saveFile(file, rootOf(now))}
          >
            {t("rootFile")}
          </Button>
          <Tabs
            label={t("system")}
            value={system}
            onChange={setSystem}
            tabs={systems.map((value) => ({ value, title: t(`systems.${value}`) }))}
          >
            <CopyBlock value={commands[system]} />
          </Tabs>
          <Advanced>
            <Field label={t("chain")}>
              <CopyBlock value={now.certificate + now.chain} />
            </Field>
          </Advanced>
          <div className="flex justify-end">
            <Button onClick={onClose}>{common("done")}</Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
const rootOf = ({ certificate, chain }: Answer<typeof contract.authorities.get>["versions"][number]) =>
  chain.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----\n?/g)?.at(-1) ?? certificate ?? "";

function Renew({ of: one, onClose }: { of: Authority; onClose: () => void }) {
  const t = useTranslations("certificates");
  const project = useProject();
  const [newKey, setNewKey] = useState(one.kind !== "root");
  const renew = useChange(contract.authorities.renew, {
    onDone: () => {
      say(t("renewed"));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("renewTitle", { name: one.name })}
      description={t(one.kind === "root" ? "renewRootText" : "renewAuthorityText")}
    >
      <Toggle label={t("newKey")} hint={t("newKeyHint")} checked={newKey} onCheckedChange={setNewKey} />
      <DialogActions onCancel={onClose}>
        <Button
          look="primary"
          busy={renew.isPending}
          onClick={() => renew.mutate({ project: project.slug, authority: one.id, body: { newKey } })}
        >
          {t("renew")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function Sure({ what, of: one, onClose }: { what: "off" | "revoke" | "remove"; of: Authority; onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const project = useProject();
  const place = { project: project.slug, authority: one.id };
  const update = useChange(contract.authorities.update, { onDone: onClose });
  const revoke = useChange(contract.authorities.revoke, { onDone: onClose });
  const remove = useChange(contract.authorities.delete, { onDone: onClose });
  const all = {
    off: { action: t("turnOff"), run: () => update.mutate({ ...place, body: { state: "off" } }) },
    revoke: { action: t("revoke"), run: () => revoke.mutate({ ...place, body: { version: one.version } }) },
    remove: { action: common("remove"), run: () => remove.mutate(place) },
  };
  return (
    <Confirm
      open
      onClose={onClose}
      title={t(`authorityAsks.${what}.title`, { name: one.name })}
      description={t(`authorityAsks.${what}.text`)}
      action={all[what].action}
      {...(what === "revoke" && { type: one.name })}
      busy={update.isPending || revoke.isPending || remove.isPending}
      onConfirm={all[what].run}
    />
  );
}

function Forget({ of: one, onClose }: { of: Profile; onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.certificateProfiles.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: one.name })}
      description={t("removeRuleText")}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, profile: one.id })}
    />
  );
}

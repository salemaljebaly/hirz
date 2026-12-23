"use client";
import { type Answer, contract } from "@hirz/contracts";
import { MonitorSmartphone, Plus, Printer, Router, Server, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Badge, Code, Empty, Notice, Skeleton } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { samplesFor } from "@/lib/client-samples";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import type { Profile } from "./parts";

type Program = Answer<typeof contract.certificateClients.list>["items"][number];
type Made = Answer<typeof contract.certificateClients.create>;
type Kind = Program["kind"];
const icons = { acme: Server, est: Router, scep: Printer, windows: MonitorSmartphone };
const kinds = Object.keys(icons) as Kind[];
const titles: Record<string, string> = {
  caddy: "Caddy",
  certbot: "certbot",
  kubernetes: "Kubernetes",
  strongswan: "strongSwan",
  powershell: "PowerShell",
};

/** Programs that fetch their certificates themselves, each with an address and a key of its own. */
export function Programs({ profiles }: { profiles: Profile[] }) {
  const t = useTranslations("certificates.programs");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { ago } = useDates();
  const manage = project.can("certificates.manage");
  const [open, setOpen] = useState<"new" | { remove: Program }>();
  const close = () => setOpen(undefined);
  const { data, error } = useApi(contract.certificateClients.list, { project: project.slug });
  const remove = useChange(contract.certificateClients.delete, { onDone: close });
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-40 rounded-xl" />;
  const add = manage && profiles.length > 0 && (
    <Button icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
      {t("add")}
    </Button>
  );
  return (
    <>
      {data.items.length === 0 ? (
        <Empty icon={<Server />} title={t("empty")} action={add}>
          {t("emptyText")}
        </Empty>
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-prose text-muted">{t("text")}</p>
            {add}
          </div>
          {data.items.map((one) => {
            const Icon = icons[one.kind];
            return (
              <RecordCard
                key={one.id}
                title={
                  <>
                    <Icon className="size-4 text-muted" aria-hidden />
                    <bdi>{one.name}</bdi>
                  </>
                }
                badges={
                  <>
                    <Badge>{t(`kinds.${one.kind}`)}</Badge>
                    {one.open && <Badge tone="warn">{t("open")}</Badge>}
                  </>
                }
                text={
                  <>
                    {t("byRule")} <bdi>{one.profile.name}</bdi>
                    {` · ${one.lastUsedAt ? t("lastUsed", { when: ago(one.lastUsedAt) }) : t("neverUsed")}`}
                  </>
                }
                actions={
                  manage && (
                    <IconButton
                      label={common("removeOne", { name: one.name })}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => setOpen({ remove: one })}
                    />
                  )
                }
              >
                <div className="grid gap-1 text-[13px] text-muted">
                  <Code className="break-all">{one.address}</Code>
                  {one.problem && (
                    <p className="text-warn">
                      {t("problem", { when: ago(one.problem.at) })} <bdi>{one.problem.text}</bdi>
                    </p>
                  )}
                </div>
              </RecordCard>
            );
          })}
        </div>
      )}
      {open === "new" && <AddProgram profiles={profiles} onClose={close} />}
      {typeof open === "object" && (
        <Confirm
          open
          onClose={close}
          title={common("removeOne", { name: open.remove.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, client: open.remove.id })}
        />
      )}
    </>
  );
}

function AddProgram({ profiles, onClose }: { profiles: Profile[]; onClose: () => void }) {
  const t = useTranslations("certificates.programs");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [made, setMade] = useState<Made>();
  const [kind, setKind] = useState<Kind>("acme");
  const [profile, setProfile] = useState(profiles[0]!.id);
  const [prove, setProve] = useState(false);
  const [open, setOpen] = useState(false);
  const create = useChange(contract.certificateClients.create, { quiet: true, onDone: setMade });
  const chosen = profiles.find(({ id }) => id === profile)!;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    const proof = kind === "acme" ? { prove: prove || open, open } : {};
    create.mutate({ project: project.slug, body: { name, kind, profile, ...proof } });
  };
  if (made) return <Ready of={made} profile={chosen} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} title={t("add")} description={t("addText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!create.error && <Notice tone="bad">{text(create.error)}</Notice>}
        <Field label={common("name")} hint={t("nameHint")}>
          <Input name="name" required maxLength={64} />
        </Field>
        <Field label={t("kind")} hint={t(`kindHints.${kind}`)}>
          <Select
            label={t("kind")}
            value={kind}
            onChange={setKind}
            options={kinds.map((value) => ({ value, label: t(`kinds.${value}`) }))}
          />
        </Field>
        {profiles.length > 1 && (
          <Field label={t("rule")} hint={t("ruleHint")}>
            <Select
              label={t("rule")}
              value={profile}
              onChange={setProfile}
              options={profiles.map(({ id, name }) => ({ value: id, label: <bdi>{name}</bdi> }))}
            />
          </Field>
        )}
        {kind === "acme" && (
          <>
            <Advanced>
              <Toggle
                label={t("prove")}
                hint={t("proveHint")}
                checked={prove || open}
                disabled={open}
                onCheckedChange={setProve}
              />
              <Toggle label={t("open")} hint={t("openHint")} checked={open} onCheckedChange={setOpen} />
            </Advanced>
            <MoreOptions what={t("more")} />
          </>
        )}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("add")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** Everything that the program has to be told, the first time and never again. */
function Ready({ of: made, profile, onClose }: { of: Made; profile: Profile; onClose: () => void }) {
  const t = useTranslations("certificates.programs");
  const common = useTranslations("common");
  const samples = samplesFor[made.kind] as Record<string, (typeof samplesFor.acme)["caddy"]>;
  const [shown, setShown] = useState(Object.keys(samples)[0]!);
  const domain = profile.permitted.find((one) => !/[@/]/.test(one))?.replace(/^[.*]+/, "") ?? "shop.internal";
  const facts = { ...made, name: `app.${domain}` };
  return (
    <Dialog open wide onClose={onClose} title={t("ready", { name: made.name })} description={t("readyText")}>
      <div className="grid gap-4">
        <Field label={t("address")}>
          <CopyBlock value={made.address} />
        </Field>
        {!made.open && (
          <div className="grid gap-4 sm:grid-cols-2">
            {made.kind !== "scep" && (
              <Field label={t(made.kind === "acme" ? "keyId" : "user")}>
                <CopyBlock value={made.user} />
              </Field>
            )}
            <Field label={t(made.kind === "acme" ? "key" : "password")}>
              <CopyBlock value={made.secret} />
            </Field>
          </div>
        )}
        {!made.open && (
          <Tabs
            label={t("setting")}
            value={shown}
            onChange={setShown}
            tabs={Object.keys(samples).map((value) => ({ value, title: titles[value]! }))}
          >
            <CopyBlock value={samples[shown]!(facts)} />
          </Tabs>
        )}
        <div className="flex justify-end">
          <Button onClick={onClose}>{common("done")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

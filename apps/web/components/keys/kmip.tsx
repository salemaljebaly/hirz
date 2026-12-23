"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Database, Download, Ellipsis, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Code, Notice } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { saveFile } from "@/lib/save-file";

type Client = Answer<typeof contract.kmip.list>["items"][number];
type Issued = Answer<typeof contract.kmip.create>;
type Open = { what: "new" } | { what: "renew" | "remove"; client: Client } | { what: "files"; issued: Issued };
const soon = 30 * 86_400_000;

/** Databases that keep their keys here. Nobody needs it on the first day, so easy mode shows it only when it is in use. */
export function KmipClients() {
  const t = useTranslations("kmip");
  const project = useProject();
  const manage = project.can("keys.manage");
  const { data } = useApi(contract.kmip.list, { project: project.slug });
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  if (!data) return null;
  return (
    <Advanced used={data.items.length > 0} otherwise={<MoreOptions what={t("moreHere")} />}>
      <section className="mt-6 grid gap-3">
        <div className="grid gap-1">
          <h2 className="font-semibold">{t("title")}</h2>
          <p className="max-w-prose text-muted">{t("text")}</p>
        </div>
        {data.address === null && (
          <Notice>{t.rich("notHere", { code: () => <Code>HIRZ_KMIP_PORT=5696</Code> })}</Notice>
        )}
        {data.items.map((client) => (
          <ClientCard
            key={client.id}
            of={client}
            manage={manage}
            here={data.address !== null}
            onOpen={(what) => setOpen({ what, client })}
          />
        ))}
        {manage && data.address !== null && (
          <Button
            className="justify-self-start"
            icon={<Plus className="size-4" />}
            onClick={() => setOpen({ what: "new" })}
          >
            {t("new")}
          </Button>
        )}
      </section>
      {open?.what === "new" && <ClientForm onClose={close} onMade={(issued) => setOpen({ what: "files", issued })} />}
      {open?.what === "renew" && (
        <ClientForm of={open.client} onClose={close} onMade={(issued) => setOpen({ what: "files", issued })} />
      )}
      {open?.what === "files" && <Files of={open.issued} onClose={close} />}
      {open?.what === "remove" && <Remove of={open.client} onClose={close} />}
    </Advanced>
  );
}

function ClientCard({
  of: client,
  manage,
  here,
  onOpen,
}: {
  of: Client;
  manage: boolean;
  here: boolean;
  onOpen: (what: "renew" | "remove") => void;
}) {
  const t = useTranslations("kmip");
  const common = useTranslations("common");
  const { ago } = useDates();
  const left = client.expiresAt ? Date.parse(client.expiresAt) - Date.now() : 0;
  return (
    <RecordCard
      title={
        <>
          <Database className="size-4 text-muted" />
          <bdi>{client.name}</bdi>
        </>
      }
      badges={left < soon && <Badge tone={left <= 0 ? "bad" : "warn"}>{t(left <= 0 ? "ended" : "endsSoon")}</Badge>}
      text={
        <>
          {t("keys", { count: client.keys })}
          {` · ${client.lastUsedAt ? t("asked", { when: ago(client.lastUsedAt) }) : t("neverAsked")}`}
          {client.expiresAt && left > 0 && ` · ${t("goodFor", { when: ago(client.expiresAt) })}`}
        </>
      }
      actions={
        manage && (
          <Menu
            trigger={
              <IconButton label={common("moreFor", { name: client.name })} icon={<Ellipsis className="size-4" />} />
            }
          >
            {here && (
              <>
                <MenuItem icon={<RefreshCw />} onSelect={() => onOpen("renew")}>
                  {t("renew")}
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
              {common("remove")}
            </MenuItem>
          </Menu>
        )
      }
    />
  );
}

/** The same for a new client and for a new certificate: only the name is known already in the second case. */
function ClientForm({
  of: client,
  onClose,
  onMade,
}: {
  of?: Client;
  onClose: () => void;
  onMade: (issued: Issued) => void;
}) {
  const t = useTranslations("kmip");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [brings, setBrings] = useState(false);
  const [endOthers, setEndOthers] = useState(false);
  const create = useChange(contract.kmip.create, { onDone: onMade, quiet: true });
  const renew = useChange(contract.kmip.renew, { onDone: onMade, quiet: true });
  const error = create.error ?? renew.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const place = { project: project.slug };
    const request = brings ? { request: String(form.get("request")) } : {};
    if (client) renew.mutate({ ...place, client: client.id, body: { endOthers, ...request } });
    else create.mutate({ ...place, body: { name: String(form.get("name")), ...request } });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={client ? t("renewTitle", { name: client.name }) : t("new")}
      description={t(client ? "renewText" : "newText")}
    >
      <form onSubmit={submit} className="grid gap-4">
        {!!error && !fieldProblem(error, "request") && <Notice tone="bad">{text(error)}</Notice>}
        {!client && (
          <Field label={common("name")} hint={t("nameHint")}>
            <Input name="name" required maxLength={100} />
          </Field>
        )}
        {client && (
          <Toggle label={t("endOthers")} hint={t("endOthersHint")} checked={endOthers} onCheckedChange={setEndOthers} />
        )}
        <Advanced>
          <Toggle label={t("brings")} hint={t("bringsHint")} checked={brings} onCheckedChange={setBrings} />
          {brings && (
            <Field label={t("request")} error={fieldProblem(error, "request")}>
              <Textarea name="request" required rows={5} dir="ltr" spellCheck={false} autoComplete="off" />
            </Field>
          )}
        </Advanced>
        <MoreOptions what={t("moreOptions")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || renew.isPending}>
            {t("make")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** Two files, because that is what nearly every program asks for: its own proof with the key, and whom to trust. */
function Files({ of: issued, onClose }: { of: Issued; onClose: () => void }) {
  const t = useTranslations("kmip");
  const common = useTranslations("common");
  const [advanced] = useAdvanced();
  const slug = issued.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "client";
  const [own, authority] = [`${slug}.pem`, "hirz-kmip-authority.pem"];
  const [host = "", port = ""] = issued.address?.split(/:(?=\d+$)/) ?? [];
  return (
    <Dialog open wide onClose={onClose} title={t("filesTitle", { name: issued.name })} description={t("filesText")}>
      <div className="grid gap-4">
        <div className="flex flex-wrap gap-2">
          <Button
            look="primary"
            icon={<Download className="size-4" />}
            onClick={() => saveFile(own, `${issued.certificate}${issued.key ?? ""}`)}
          >
            {t(issued.key ? "ownFile" : "ownCertificate")}
          </Button>
          <Button icon={<Download className="size-4" />} onClick={() => saveFile(authority, issued.authority)}>
            {t("authorityFile")}
          </Button>
        </div>
        {issued.key && <Notice tone="warn">{t("once")}</Notice>}
        <Field label={t("address")}>
          <CopyBlock value={issued.address ?? ""} />
        </Field>
        <Field label={t("mongo")}>
          <CopyBlock
            value={`mongod --enableEncryption \\\n  --kmipServerName ${host} --kmipPort ${port} \\\n  --kmipServerCAFile ${authority} \\\n  --kmipClientCertificateFile ${own}`}
          />
        </Field>
        {advanced && (
          <Field label={t("certificate")}>
            <CopyBlock value={issued.certificate} />
          </Field>
        )}
        <div className="flex justify-end">
          <Button onClick={onClose}>{common("done")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function Remove({ of: client, onClose }: { of: Client; onClose: () => void }) {
  const t = useTranslations("kmip");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.kmip.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: client.name })}
      description={t("removeText", { count: client.keys })}
      action={common("remove")}
      type={client.name}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, client: client.id })}
    />
  );
}

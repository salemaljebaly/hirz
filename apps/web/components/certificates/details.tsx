"use client";
import { type Answer, clientKinds, contract, revokeReasons } from "@hirz/contracts";
import { Ban, Clock, Download, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Copy } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Badge, Code, Notice, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { saveBytes, saveFile } from "@/lib/save-file";
import { apart } from "@/lib/text";
import { Deliveries, type Delivery, SendCertificate, StopDelivery } from "./deliveries";
import { fileOf, StateBadge } from "./parts";

type Details = Answer<typeof contract.certificates.get>;
/** These came through a program, which asks for the next one by itself. */
const enrolled = new Set<string>(clientKinds);
type Ask = "files" | "renew" | "revoke" | "cancel" | "remove" | "send" | { edit: Delivery } | { stop: Delivery };
const currentOf = (one: Details) => one.versions.find(({ version }) => version === one.version);
/** The newest one, while it is not here yet or never came. */
const orderOf = ({ versions: [last] }: Details) =>
  last && ["ordering", "failed"].includes(last.state) ? last : undefined;

export function CertificateDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const text = useErrorText();
  const project = useProject();
  const { data, error } = useApi(
    contract.certificates.get,
    { project: project.slug, certificate: id },
    { refetchInterval: (now) => (now && orderOf(now)?.state === "ordering" ? 3000 : false) },
  );
  const [ask, setAsk] = useState<Ask>();
  const back = () => setAsk(undefined);
  if (data && ask === "files") return <Files of={data} onClose={back} />;
  if (data && ask === "renew") return <Renew of={data} onClose={back} />;
  if (data && ask === "revoke") return <Revoke of={data} onClose={back} />;
  if (data && ask === "cancel") return <Cancel of={data} onClose={back} onDone={onClose} />;
  if (data && ask === "remove") return <Remove of={data} onClose={back} onDone={onClose} />;
  if (data && ask === "send") return <SendCertificate of={data} onClose={back} />;
  if (data && typeof ask === "object")
    return "edit" in ask ? (
      <SendCertificate of={data} current={ask.edit} onClose={back} />
    ) : (
      <StopDelivery of={ask.stop} onClose={back} />
    );
  return (
    <Drawer open wide onClose={onClose} title={<bdi className="break-all">{data?.name ?? "…"}</bdi>}>
      {error && !data ? (
        <Notice tone="bad">{text(error)}</Notice>
      ) : data ? (
        <View of={data} onAsk={setAsk} />
      ) : (
        <Skeleton className="h-64 rounded-lg" />
      )}
    </Drawer>
  );
}

function View({ of: one, onAsk }: { of: Details; onAsk: (ask: Ask) => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const { ago, full } = useDates();
  const project = useProject();
  const update = useChange(contract.certificates.update);
  const look = useChange(contract.certificates.renew, { onDone: () => say(t("order.looking")) });
  const now = currentOf(one);
  const order = orderOf(one);
  const issue = project.can("certificates.issue");
  const ours = !!one.authority;
  return (
    <div className="grid gap-5">
      {order ? (
        <Order of={order} by={one.authority?.name ?? one.name} />
      ) : (
        one.problem && <Notice tone="warn">{t("problem", { problem: apart(one.problem) })}</Notice>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
        <dt className="text-muted">{t("state")}</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <StateBadge of={one} />
          {one.endsAt && (
            <time dateTime={one.endsAt} title={full(one.endsAt)}>
              {t("endsWhen", { when: ago(one.endsAt) })}
            </time>
          )}
        </dd>
        <dt className="text-muted">{t("names")}</dt>
        <dd className="flex flex-wrap gap-x-3 gap-y-1">
          {(one.names.length ? one.names : [one.name]).map((name) => (
            <Code key={name} className="break-all">
              {name}
            </Code>
          ))}
        </dd>
        <dt className="text-muted">{t("from")}</dt>
        <dd>
          <bdi>{one.authority?.name ?? t("elsewhere")}</bdi>
          {one.profile && (
            <>
              {" · "}
              <bdi>{one.profile.name}</bdi>
            </>
          )}
        </dd>
        <dt className="text-muted">{t(one.via === "found" ? "foundBy" : "owner")}</dt>
        <dd>
          <bdi>{one.owner.name}</bdi>
        </dd>
        <Advanced>
          <dt className="text-muted">{t("usedFor")}</dt>
          <dd>{one.usages.map((usage) => t(`usages.${usage}`)).join(" · ") || "—"}</dd>
          <dt className="text-muted">{t("keyKind")}</dt>
          <dd>
            <Code>{one.keyKind}</Code>
          </dd>
          {now?.serial && (
            <>
              <dt className="text-muted">{t("serial")}</dt>
              <dd className="flex items-center gap-1">
                <Code className="break-all">{now.serial}</Code>
                <Copy value={now.serial} />
              </dd>
              <dt className="text-muted">{t("fingerprint")}</dt>
              <dd>
                <Code className="break-all">{now.fingerprint}</Code>
              </dd>
            </>
          )}
        </Advanced>
      </dl>
      {ours && one.hasKey && issue && !["revoked", "ordering"].includes(one.state) && (
        <Toggle
          label={t("renews")}
          hint={one.nextTryAt ? t("renewsWhen", { when: ago(one.nextTryAt) }) : t("renewsNot")}
          checked={!!one.renewDays}
          disabled={update.isPending}
          onCheckedChange={(on) =>
            update.mutate({ project: project.slug, certificate: one.id, body: { renewDays: on ? 30 : null } })
          }
        />
      )}
      {ours && !one.hasKey && enrolled.has(one.via) && <p className="text-[13px] text-muted">{t("renewsByProgram")}</p>}
      <div className="flex flex-wrap gap-2">
        {now?.certificate && (
          <Button look="primary" icon={<Download className="size-4" />} onClick={() => onAsk("files")}>
            {t("download")}
          </Button>
        )}
        {ours && issue && order?.state !== "ordering" && (
          <Button icon={<RefreshCw className="size-4" />} onClick={() => onAsk("renew")}>
            {t(order?.state === "failed" ? "tryAgain" : "renew")}
          </Button>
        )}
        {issue && !!order?.records.length && (
          <Button
            look="primary"
            busy={look.isPending}
            onClick={() => look.mutate({ project: project.slug, certificate: one.id, body: {} })}
          >
            {t("order.look")}
          </Button>
        )}
        {issue && one.state === "ordering" && (
          <Button icon={<Ban className="size-4" />} onClick={() => onAsk("cancel")}>
            {t("cancelOrder")}
          </Button>
        )}
        {ours && issue && (one.state === "good" || one.state === "ending") && (
          <Button icon={<Ban className="size-4" />} onClick={() => onAsk("revoke")}>
            {t("revoke")}
          </Button>
        )}
        {project.can("certificates.manage") && (!ours || ["ended", "failed", "revoked"].includes(one.state)) && (
          <Button icon={<Trash2 className="size-4" />} onClick={() => onAsk("remove")}>
            {common("remove")}
          </Button>
        )}
      </div>
      <Deliveries
        of={one}
        onSend={() => onAsk("send")}
        onEdit={(edit) => onAsk({ edit })}
        onStop={(stop) => onAsk({ stop })}
      />
      {one.places.length > 0 && <Places of={one} />}
      {one.versions.length > 1 && (
        <section className="grid gap-2">
          <h3 className="font-semibold">{t("versions")}</h3>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {one.versions.map((version) => (
              <li key={version.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <span className="font-medium">{t("version", { version: version.version })}</span>
                {version.state !== "on" && (
                  <Badge tone={version.state === "revoked" || version.state === "failed" ? "bad" : "neutral"}>
                    {t(`states.${version.state}`)}
                  </Badge>
                )}
                <span className="text-[13px] text-muted">
                  <time dateTime={version.createdAt} title={full(version.createdAt)}>
                    {t("madeAt", { when: ago(version.createdAt) })}
                  </time>
                  {version.endsAt && ` · ${t("endsWhen", { when: ago(version.endsAt) })}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One that an authority of others still has to sign: what it waits for, and why it did not come. */
function Order({ of: order, by }: { of: Details["versions"][number]; by: string }) {
  const t = useTranslations("certificates.order");
  if (order.state === "failed")
    return (
      <Notice tone="bad">
        {t("failed", { name: apart(by) })}
        {order.problem && ` ${order.problem}`}
      </Notice>
    );
  return (
    <section className="grid gap-3 rounded-lg border border-line p-4" aria-live="polite">
      <div className="grid gap-1">
        <h3 className="flex items-center gap-2 font-semibold">
          <Clock className="size-4 text-muted" aria-hidden />
          {t(order.records.length ? "records" : "waiting", { name: apart(by) })}
        </h3>
        <p className="text-muted">{t(order.records.length ? "recordsText" : "waitingText", { name: apart(by) })}</p>
      </div>
      {order.records.map(({ name, type, value }) => (
        <dl key={`${name} ${value}`} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
          {Object.entries({ type, name, value }).map(([field, text]) => (
            <Fragment key={field}>
              <dt className="text-muted">{t(field as "type")}</dt>
              <dd className="flex items-center gap-1">
                <Code className="break-all">{text}</Code>
                {field !== "type" && <Copy value={text} />}
              </dd>
            </Fragment>
          ))}
        </dl>
      ))}
      {order.problem && <Notice tone="warn">{order.problem}</Notice>}
    </section>
  );
}

function Cancel({ of: one, onClose, onDone }: { of: Details; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("certificates");
  const project = useProject();
  const revoke = useChange(contract.certificates.revoke, { onDone });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("cancelTitle", { name: one.name })}
      description={t("cancelText")}
      action={t("cancelOrder")}
      busy={revoke.isPending}
      onConfirm={() => revoke.mutate({ project: project.slug, certificate: one.id, body: {} })}
    />
  );
}

/** Where it was seen, and whether the newest is there already. */
function Places({ of: one }: { of: Details }) {
  const t = useTranslations("certificates");
  const { ago, full } = useDates();
  const seen = Map.groupBy(one.places, ({ place, serverName, version }) => `${place} ${serverName} ${version}`);
  return (
    <section className="grid gap-2">
      <h3 className="font-semibold">{t("places")}</h3>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {[...seen].map(([key, all]) => {
          const { place, serverName, version } = all[0]!;
          const last = all
            .map(({ lastSeenAt }) => lastSeenAt)
            .sort()
            .at(-1)!;
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
              <Code className="break-all">{place}</Code>
              {serverName && <Code className="break-all">{serverName}</Code>}
              {one.version > version && <Badge tone="warn">{t("placeOld")}</Badge>}
              <span className="text-[13px] text-muted">
                <time dateTime={last} title={full(last)}>
                  {t("seen", { when: ago(last) })}
                </time>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const forms = ["pem", "pfx"] as const;
/** What a server needs: everybody fetches the certificate, and only who may the private key. */
function Files({ of: one, onClose }: { of: Details; onClose: () => void }) {
  const t = useTranslations("certificates");
  const project = useProject();
  const mayKey = one.hasKey && project.can("certificates.keys");
  const [form, setForm] = useState<(typeof forms)[number]>("pem");
  const name = fileOf(one.name);
  const now = currentOf(one)!;
  const files = useChange(contract.certificates.files, {
    onDone: ({ certificate, chain, key, pfx }) => {
      if (pfx) saveBytes(`${name}.pfx`, Uint8Array.fromBase64(pfx));
      else {
        saveFile(`${name}.crt`, certificate + chain);
        if (key) saveFile(`${name}.key`, key);
      }
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    files.mutate({ project: project.slug, certificate: one.id, body: form === "pfx" ? { password } : {} });
  };
  return (
    <Dialog open onClose={onClose} title={t("download")} description={t(mayKey ? "downloadText" : "downloadPublic")}>
      {mayKey ? (
        <form onSubmit={submit} className="grid gap-4">
          <Field label={t("for")} hint={t(`formHints.${form}`, { name })}>
            <Select
              label={t("for")}
              value={form}
              onChange={setForm}
              options={forms.map((value) => ({ value, label: t(`forms.${value}`) }))}
            />
          </Field>
          {form === "pfx" && (
            <Field label={t("password")} hint={t("passwordHint")}>
              <Input name="password" type="password" required minLength={8} autoComplete="new-password" dir="ltr" />
            </Field>
          )}
          <DialogActions onCancel={onClose}>
            <Button type="submit" look="primary" icon={<Download className="size-4" />} busy={files.isPending}>
              {t("download")}
            </Button>
          </DialogActions>
        </form>
      ) : (
        <DialogActions onCancel={onClose}>
          <Button
            look="primary"
            icon={<Download className="size-4" />}
            onClick={() => {
              saveFile(`${name}.crt`, now.certificate! + now.chain);
              onClose();
            }}
          >
            {t("download")}
          </Button>
        </DialogActions>
      )}
    </Dialog>
  );
}

function Renew({ of: one, onClose }: { of: Details; onClose: () => void }) {
  const t = useTranslations("certificates");
  const project = useProject();
  const text = useErrorText();
  const renew = useChange(contract.certificates.renew, {
    quiet: true,
    onDone: ({ certificate }) => {
      say(t(certificate && orderOf(certificate) ? "ordered" : "renewed"));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const request = new FormData(event.currentTarget).get("request");
    renew.mutate({
      project: project.slug,
      certificate: one.id,
      body: request ? { request: String(request) } : {},
    });
  };
  const problem = fieldProblem(renew.error, "request");
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("renewTitle", { name: one.name })}
      description={t(one.hasKey ? "renewText" : "renewRequestText")}
    >
      <form onSubmit={submit} className="grid gap-4">
        {!!renew.error && !problem && <Notice tone="bad">{text(renew.error)}</Notice>}
        {!one.hasKey && (
          <Field label={t("request")} error={problem}>
            <Textarea name="request" required rows={5} dir="ltr" spellCheck={false} autoComplete="off" />
          </Field>
        )}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={renew.isPending}>
            {t("renew")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function Revoke({ of: one, onClose }: { of: Details; onClose: () => void }) {
  const t = useTranslations("certificates");
  const project = useProject();
  const [reason, setReason] = useState<(typeof revokeReasons)[number]>("unspecified");
  const revoke = useChange(contract.certificates.revoke, {
    onDone: () => {
      say(t("revoked"));
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("revokeTitle", { name: one.name })} description={t("revokeText")}>
      <Field label={t("why")}>
        <Select
          label={t("why")}
          value={reason}
          onChange={setReason}
          options={revokeReasons.map((value) => ({ value, label: t(`reasons.${value}`) }))}
        />
      </Field>
      <DialogActions onCancel={onClose}>
        <Button
          look="danger"
          busy={revoke.isPending}
          onClick={() => revoke.mutate({ project: project.slug, certificate: one.id, body: { reason } })}
        >
          {t("revoke")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function Remove({ of: one, onClose, onDone }: { of: Details; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.certificates.delete, { onDone });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: one.name })}
      description={t("removeText")}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, certificate: one.id })}
    />
  );
}

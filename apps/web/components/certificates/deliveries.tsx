"use client";
import { type Answer, ApiError, contract, type DeliveryKind, deliveryFacts, deliveryKindNames } from "@hirz/contracts";
import { PencilLine, Send, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { ServicePicker } from "@/components/connections/service-picker";
import { WithConnection } from "@/components/connections/with-connection";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Gallery } from "@/components/ui/gallery";
import { Badge, Notice, type Tone } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { MoreOptions } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";

export type Delivery = Answer<typeof contract.certificateDeliveries.list>["items"][number];
type Certificate = Pick<Answer<typeof contract.certificates.get>, "id" | "name" | "keyKind" | "hasKey" | "state">;
const tones: Record<Delivery["state"], Tone> = {
  waiting: "info",
  running: "info",
  there: "good",
  trying: "warn",
  stuck: "bad",
};

/** Where one certificate goes, and how each of them is doing. */
export function Deliveries({
  of,
  onSend,
  onEdit,
  onStop,
}: {
  of: Certificate;
  onSend: () => void;
  onEdit: (one: Delivery) => void;
  onStop: (one: Delivery) => void;
}) {
  const t = useTranslations("certificates.deliveries");
  const common = useTranslations("common");
  const project = useProject();
  const { ago, full } = useDates();
  const { data } = useApi(
    contract.certificateDeliveries.list,
    { project: project.slug, query: { certificate: of.id } },
    {
      refetchInterval: (now) =>
        now?.items.some(({ state }) => state === "waiting" || state === "running") ? 1500 : 15_000,
    },
  );
  const again = useChange(contract.certificateDeliveries.run, { onDone: () => say(t("sending")) });
  const [keys, issue] = [project.can("certificates.keys"), project.can("certificates.issue")];
  const may = keys && of.hasKey && of.state !== "revoked";
  if (!data || (!data.items.length && !may)) return null;
  const add = may && (
    <Button size="sm" icon={<Send className="size-3.5" />} onClick={onSend}>
      {t("add")}
    </Button>
  );
  return (
    <section className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t("title")}</h3>
        {add}
      </div>
      {!data.items.length ? (
        <p className="text-[13px] text-muted">{t("text")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((one) => {
            const { title } = deliveryFacts(one.kind);
            const name = `${title}, ${one.connection.name}`;
            return (
              <li key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <div className="grid min-w-0 grow gap-0.5">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    <bdi>{one.connection.name}</bdi>
                    <Badge tone={tones[one.state]}>{t(`states.${one.state}`)}</Badge>
                  </span>
                  <span className="text-[13px] text-muted">
                    {title !== one.connection.name && <bdi>{title}</bdi>}
                    {one.deliveredAt && (
                      <>
                        {title !== one.connection.name && " · "}
                        <time dateTime={one.deliveredAt} title={full(one.deliveredAt)}>
                          {t("arrived", { version: one.version ?? 0, when: ago(one.deliveredAt) })}
                        </time>
                      </>
                    )}
                    {one.leftovers > 0 && ` · ${t("leftovers", { count: one.leftovers })}`}
                  </span>
                </div>
                <span className="flex items-center gap-1">
                  {issue && one.state !== "running" && (
                    <IconButton
                      label={t("again", { name })}
                      icon={<Send className="size-4" />}
                      disabled={again.isPending}
                      onClick={() => again.mutate({ project: project.slug, delivery: one.id })}
                    />
                  )}
                  {keys && (
                    <IconButton
                      label={common("editOne", { name })}
                      icon={<PencilLine className="size-4" />}
                      onClick={() => onEdit(one)}
                    />
                  )}
                  {issue && (
                    <IconButton
                      label={t("stop", { name })}
                      icon={<Unplug className="size-4" />}
                      onClick={() => onStop(one)}
                    />
                  )}
                </span>
                {one.problem && (
                  <p className="basis-full text-[13px] text-warn">
                    <bdi>{one.problem}</bdi>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function StopDelivery({ of: one, onClose }: { of: Delivery; onClose: () => void }) {
  const t = useTranslations("certificates.deliveries");
  const project = useProject();
  const stop = useChange(contract.certificateDeliveries.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("stopTitle", { name: one.connection.name })}
      description={t("stopText")}
      action={t("stopIt")}
      busy={stop.isPending}
      onConfirm={() => stop.mutate({ project: project.slug, delivery: one.id })}
    />
  );
}

/** Which place, over which connection, and where exactly there. */
export function SendCertificate({
  of,
  current,
  onClose,
}: {
  of: Certificate;
  current?: Delivery;
  onClose: () => void;
}) {
  const t = useTranslations("certificates.deliveries");
  const [kind, setKind] = useState<DeliveryKind | undefined>(current?.kind);
  if (!kind) {
    const fitting = deliveryKindNames.map((key) => ({ key, ...deliveryFacts(key) }));
    const tiles = fitting
      .filter(({ keyKinds }) => keyKinds.includes(of.keyKind))
      .map(({ key, title }) => ({ key, title }));
    return (
      <Drawer open wide onClose={onClose} title={t("add")} description={t("addText")}>
        <Gallery label={t("find")} tiles={tiles} onPick={setKind} />
      </Drawer>
    );
  }
  const { title, connection: needed } = deliveryFacts(kind);
  return (
    <Drawer open onClose={onClose} title={<bdi>{title}</bdi>} description={t(`kinds.${kind}`)}>
      <WithConnection title={title} needed={needed} current={current?.connection.id}>
        {({ connection, field, another }) => (
          <div className="grid gap-4">
            {field}
            {another && <div>{another}</div>}
            <Form key={kind} {...{ of, kind, connection, current, onClose }} />
          </div>
        )}
      </WithConnection>
    </Drawer>
  );
}

type Other = { name: string | null; endsAt: string | null };
function Form({
  of,
  kind,
  connection,
  current,
  onClose,
}: {
  of: Certificate;
  kind: DeliveryKind;
  connection: string;
  current: Delivery | undefined;
  onClose: () => void;
}) {
  const t = useTranslations("certificates.deliveries");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { day } = useDates();
  const form = useSettingsForm(deliveryFacts(kind).settings, current?.settings);
  const [address, setAddress] = useState(current?.address ?? "");
  const onDone = () => {
    say(t("sending"));
    onClose();
  };
  const create = useChange(contract.certificateDeliveries.create, { quiet: true, onDone });
  const update = useChange(contract.certificateDeliveries.update, { quiet: true, onDone });
  const error = create.error ?? update.error;
  const busy = create.isPending || update.isPending;
  // Somebody else's certificate is there. It goes only when a person says so.
  const other =
    error instanceof ApiError && error.code === "conflict" && "endsAt" in error.details
      ? (error.details as Other)
      : undefined;
  const send = (replace: boolean) => {
    const body = { connection, settings: form.read(), address: address.trim() || null, replace };
    if (current) update.mutate({ project: project.slug, delivery: current.id, body });
    else create.mutate({ project: project.slug, certificate: of.id, body: { ...body, kind } });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send(false);
  };
  const wrongAddress = fieldProblem(error, "address");
  return (
    <form onSubmit={submit} className="grid gap-4">
      <SettingsFields
        form={form}
        of={`delivery_${kind}`}
        kept={current?.hasSecret ?? false}
        error={error}
        pick={({ set, ...rest }) => (
          <ServicePicker
            key={connection}
            of="delivery"
            {...{ kind, connection }}
            given={form.read}
            onChange={set}
            {...rest}
          />
        )}
      />
      <Field label={t("address")} hint={t("addressHint")} error={wrongAddress} optional={common("optional")}>
        <Input
          value={address}
          onValueChange={(next) => setAddress(String(next))}
          placeholder="shop.example.com:443"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
        />
      </Field>
      <MoreOptions what={t("more")} />
      {other ? (
        <Notice tone="warn">
          <span ref={(shown) => shown?.scrollIntoView({ block: "center" })} className="grid justify-items-start gap-2">
            <span>
              {t(other.endsAt ? "otherUntil" : "other", {
                name: apart(other.name ?? "?"),
                when: other.endsAt ? day(other.endsAt) : "",
              })}
            </span>
            <Button size="sm" busy={busy} onClick={() => send(true)}>
              {t("replace")}
            </Button>
          </span>
        </Notice>
      ) : (
        !!error && !wrongAddress && <Notice tone="bad">{text(error)}</Notice>
      )}
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={busy}>
          {current ? common("save") : t("send")}
        </Button>
      </DialogActions>
    </form>
  );
}

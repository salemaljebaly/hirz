"use client";
import {
  type CertificateServiceKind,
  certificateServiceFacts,
  certificateServiceKinds,
  contract,
  dnsConnections,
} from "@hirz/contracts";
import { Plug } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { ConnectService } from "@/components/connections/connect";
import { ServicePicker } from "@/components/connections/service-picker";
import { useConnections, WithConnection } from "@/components/connections/with-connection";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Gallery } from "@/components/ui/gallery";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";
import type { Authority } from "./parts";

const tiles = certificateServiceKinds.map((key) => ({ key, title: certificateServiceFacts(key).title }));

/** Certificates from an authority of others: which one, over which connection, and who writes its records into DNS. */
export function ServiceAuthority({ current, onClose }: { current?: Authority; onClose: () => void }) {
  const t = useTranslations("certificates.services");
  const [kind, setKind] = useState(current?.service?.kind);
  if (!kind)
    return (
      <Dialog open wide onClose={onClose} title={t("add")} description={t("text")}>
        <Gallery label={t("find")} tiles={tiles} onPick={setKind} />
      </Dialog>
    );
  const { title, connection: needed } = certificateServiceFacts(kind);
  return (
    <Dialog
      open
      onClose={onClose}
      title={current ? <bdi>{current.name}</bdi> : t("from", { name: title })}
      description={t(`kinds.${kind}`)}
    >
      <WithConnection title={title} needed={needed} current={current?.service?.connection.id}>
        {({ connection, field, another }) => (
          <div className="grid gap-4">
            {field}
            {another && <div>{another}</div>}
            <Form key={kind} {...{ kind, connection, current, onClose }} />
          </div>
        )}
      </WithConnection>
    </Dialog>
  );
}

function Form({
  kind,
  connection,
  current,
  onClose,
}: {
  kind: CertificateServiceKind;
  connection: string;
  current: Authority | undefined;
  onClose: () => void;
}) {
  const t = useTranslations("certificates.services");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const facts = certificateServiceFacts(kind);
  const form = useSettingsForm(facts.settings, current?.service?.settings);
  const { items = [] } = useConnections();
  const [chosen, setChosen] = useState<string | null | undefined>(current && (current.service?.dns?.id ?? null));
  const dns = !facts.dns
    ? null
    : chosen === undefined
      ? (items.find((one) => dnsConnections.some((name) => name === one.kind))?.id ?? null)
      : chosen;
  const onDone = () => {
    say(current ? common("saved") : t("added"));
    onClose();
  };
  const connect = useChange(contract.authorities.connect, { quiet: true, onDone });
  const update = useChange(contract.authorities.update, { quiet: true, onDone });
  const error = connect.error ?? update.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    const body = { name, connection, dns, settings: form.read() };
    if (current) update.mutate({ project: project.slug, authority: current.id, body });
    else connect.mutate({ project: project.slug, body: { ...body, service: kind } });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <Field label={common("name")}>
        <Input name="name" required maxLength={64} defaultValue={current?.name ?? facts.title} />
      </Field>
      <SettingsFields
        form={form}
        of={`authority_${kind}`}
        error={error}
        pick={({ set, ...rest }) => (
          <ServicePicker
            key={connection}
            of="certificate"
            {...{ kind, connection }}
            given={form.read}
            onChange={set}
            {...rest}
          />
        )}
      />
      {facts.dns && <DnsChoice value={dns} onChange={setChosen} sometimes={facts.dns === "sometimes"} />}
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={connect.isPending || update.isPending}>
          {current ? common("save") : t("use")}
        </Button>
      </DialogActions>
    </form>
  );
}

const byHand = "by-hand";
/** Who writes the records that prove a name is ours: a connection to where the names are kept, or a person. */
function DnsChoice({
  value,
  onChange,
  sometimes,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  sometimes: boolean;
}) {
  const t = useTranslations("certificates.services");
  const { can } = useSession();
  const { items = [] } = useConnections();
  const [connecting, setConnecting] = useState(false);
  const fitting = items.filter(({ kind }) => dnsConnections.some((one) => one === kind));
  return (
    <div className="grid justify-items-start gap-2">
      <Field
        className="w-full"
        label={t("dns")}
        hint={t(value ? (sometimes ? "dnsSometimes" : "dnsHint") : "byHandHint")}
      >
        <Select
          label={t("dns")}
          value={value ?? byHand}
          onChange={(next) => onChange(next === byHand ? null : next)}
          options={[
            ...fitting.map(({ id, name }) => ({ value: id, label: <bdi>{name}</bdi> })),
            { value: byHand, label: t("byHand") },
          ]}
        />
      </Field>
      {can("connections.manage") && (
        <Button size="sm" icon={<Plug className="size-3.5" />} onClick={() => setConnecting(true)}>
          {t("connectDns")}
        </Button>
      )}
      {connecting && (
        <ConnectService kinds={dnsConnections} onClose={() => setConnecting(false)} onDone={({ id }) => onChange(id)} />
      )}
    </div>
  );
}

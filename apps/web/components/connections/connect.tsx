"use client";
import {
  type Answer,
  type ConnectionKind,
  connectionKinds,
  connectionSettings,
  connectionTitles,
  contract,
} from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { KindForm } from "@/components/kind-form";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field } from "@/components/ui/field";
import { Gallery } from "@/components/ui/gallery";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced } from "@/lib/advanced";
import { useApi, useChange } from "@/lib/api";
import { useSession } from "@/lib/session";

export type Connection = Answer<typeof contract.connections.list>["items"][number];
const byTitle = [...connectionKinds].sort((a, b) => connectionTitles[a].localeCompare(connectionTitles[b]));

/** Choose a service, give its credential. It is tried before it is stored, so a connection that is made works. */
export function ConnectService({
  current = null,
  kinds = byTitle,
  onClose,
  onDone,
}: {
  current?: Connection | null;
  /** Only these, when somebody came for one of them. */
  kinds?: readonly ConnectionKind[];
  onClose: () => void;
  onDone?: (connection: Connection) => void;
}) {
  const t = useTranslations("connections");
  const [kind, setKind] = useState<ConnectionKind | undefined>(
    current?.kind ?? (kinds.length === 1 ? kinds[0] : undefined),
  );
  const [projects, setProjects] = useState<string[] | null>(current?.projects ?? null);
  const [gateway, setGateway] = useState(current?.gateway?.id ?? null);
  const done = (connection: Connection) => {
    say(t("works", { name: connection.account ?? connection.name }));
    onDone?.(connection);
    onClose();
  };
  const create = useChange(contract.connections.create, { onDone: done, quiet: true });
  const update = useChange(contract.connections.update, { onDone: done, quiet: true });
  if (!kind)
    return (
      <Dialog open wide onClose={onClose} title={t("new")} description={t("chooseText")}>
        <Gallery
          label={t("find")}
          tiles={kinds.map((key) => ({ key, title: connectionTitles[key] }))}
          onPick={setKind}
        />
      </Dialog>
    );
  const one = { [kind]: connectionSettings[kind] } as Record<
    ConnectionKind,
    (typeof connectionSettings)[ConnectionKind]
  >;
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={current?.name ?? t("connect", { name: connectionTitles[kind] })}
      description={t("newText")}
    >
      <KindForm
        kinds={one}
        kindName={(name) => connectionTitles[name]}
        of="connection"
        current={current}
        onClose={onClose}
        busy={create.isPending || update.isPending}
        error={create.error ?? update.error}
        action={current ? t("tryAndSave") : t("tryAndConnect")}
        onSubmit={({ name, settings }) =>
          current
            ? update.mutate({ connection: current.id, body: { name, settings, projects, gateway } })
            : create.mutate({ body: { kind, name, settings, projects, gateway } })
        }
      >
        <WayChoice value={gateway} onChange={setGateway} />
        <Advanced used={!!projects}>
          <ProjectChoice value={projects} onChange={setProjects} />
        </Advanced>
      </KindForm>
    </Dialog>
  );
}

/** Straight to the service, or through a gateway inside its network. Whoever has no gateway is not asked. */
export function WayChoice({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const t = useTranslations("connections");
  const { can } = useSession();
  const { data } = useApi(contract.gateways.list, {}, { enabled: can("gateways.read") });
  if (!data?.items.length) return null;
  return (
    <Field label={t("way")} hint={t("wayHint")}>
      <Select
        label={t("way")}
        value={value ?? "direct"}
        onChange={(next) => onChange(next === "direct" ? null : next)}
        options={[
          { value: "direct", label: t("direct") },
          ...data.items.map(({ id, name }) => ({ value: id, label: t("through", { name }) })),
        ]}
      />
    </Field>
  );
}

/** Which projects may use a connection. Nobody chose any means every project. */
function ProjectChoice({ value, onChange }: { value: string[] | null; onChange: (value: string[] | null) => void }) {
  const t = useTranslations("connections");
  const { data } = useApi(contract.projects.list);
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-[13px] font-medium">{t("projects")}</legend>
      <Checkbox label={t("everyProject")} checked={!value} onCheckedChange={(on) => onChange(on ? null : [])} />
      {value && (
        <div className="ms-6.5 grid max-h-44 gap-2 overflow-y-auto">
          {data?.items.map(({ id, name }) => (
            <Checkbox
              key={id}
              label={name}
              checked={value.includes(id)}
              onCheckedChange={(on) => onChange(on ? [...value, id] : value.filter((other) => other !== id))}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}

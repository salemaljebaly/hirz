"use client";
import { type ConnectionKind, contract } from "@hirz/contracts";
import { Plug } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { ConnectService } from "@/components/connections/connect";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Empty } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useApi } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";

/** The connections that this project may use, and those services among them that are connected. */
export function useConnections() {
  const project = useProject();
  const { data } = useApi(contract.connections.usable, { project: project.slug });
  const kinds = new Set(data?.items.map(({ kind }) => kind));
  return { items: data?.items, has: (needed: readonly string[]) => needed.some((kind) => kinds.has(kind as never)) };
}

/** Whatever needs a connection gets one here: the one that exists, a choice of them, or a new one. */
export function WithConnection({
  title,
  needed,
  current,
  children,
}: {
  title: string;
  needed: readonly ConnectionKind[];
  current?: string | undefined;
  children: (given: { connection: string; field: ReactNode; another: ReactNode }) => ReactNode;
}) {
  const t = useTranslations("services");
  const { can } = useSession();
  const { items } = useConnections();
  const [chosen, setChosen] = useState(current);
  const [connecting, setConnecting] = useState(false);
  if (!items) return null;
  const fitting = items.filter(({ kind }) => needed.includes(kind));
  const connection = chosen ?? fitting[0]?.id;
  const connect = can("connections.manage") && (
    <Button size="sm" icon={<Plug className="size-3.5" />} onClick={() => setConnecting(true)}>
      {t(fitting.length ? "another" : "connectFirst", { name: title })}
    </Button>
  );
  return (
    <>
      {connection ? (
        children({
          connection,
          another: connect,
          field: (
            <Field label={t("connection")}>
              <Select
                label={t("connection")}
                value={connection}
                onChange={setChosen}
                options={fitting.map((one) => ({ value: one.id, label: one.name }))}
              />
            </Field>
          ),
        })
      ) : (
        <Empty icon={<Plug />} title={t("notConnected", { name: title })} action={connect}>
          {t(connect ? "notConnectedText" : "notConnectedMember")}
        </Empty>
      )}
      {connecting && (
        <ConnectService kinds={needed} onClose={() => setConnecting(false)} onDone={({ id }) => setChosen(id)} />
      )}
    </>
  );
}

"use client";
import { type Answer, contract, streamSettings } from "@hirz/contracts";
import { Pause, Play, Plus, Radio, Send, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { KindForm } from "@/components/kind-form";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog } from "@/components/ui/dialog";
import { Badge, Empty, Notice } from "@/components/ui/parts";
import { RecordCard } from "@/components/ui/record";
import { say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";

type Stream = Answer<typeof contract.audit.streams>["items"][number];

/** Other systems that get a copy of every event. */
export function Streams() {
  const t = useTranslations("audit.streams");
  const common = useTranslations("common");
  const { ago } = useDates();
  const { data } = useApi(contract.audit.streams, {}, { refetchInterval: 15_000 });
  const [open, setOpen] = useState<Stream | "new">();
  const [removing, setRemoving] = useState<Stream>();
  const close = () => setOpen(undefined);
  const create = useChange(contract.audit.createStream, { onDone: close, quiet: true });
  const update = useChange(contract.audit.updateStream, { onDone: close, quiet: true });
  const pause = useChange(contract.audit.updateStream);
  const test = useChange(contract.audit.testStream, { onDone: () => say(t("arrived")) });
  const remove = useChange(contract.audit.deleteStream, { onDone: () => setRemoving(undefined) });
  const start = (stream: Stream | "new") => {
    create.reset();
    update.reset();
    setOpen(stream);
  };
  const current = open === "new" ? null : (open ?? null);
  const add = (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => start("new")}>
      {t("new")}
    </Button>
  );
  return (
    <>
      {data && !data.items.length ? (
        <Empty icon={<Radio />} title={t("empty")} action={add}>
          {t("emptyText")}
        </Empty>
      ) : (
        <>
          {add}
          {data?.items.map((stream) => (
            <RecordCard
              key={stream.id}
              title={stream.name}
              badges={
                <>
                  <Badge>{t(`kinds.${stream.kind}`)}</Badge>
                  <Badge tone={stream.paused ? "neutral" : stream.failingSince ? "bad" : "good"}>
                    {t(stream.paused ? "paused" : stream.failingSince ? "failing" : "running")}
                  </Badge>
                </>
              }
              text={
                <>
                  {stream.sentAt ? t("sent", { when: ago(stream.sentAt) }) : t("neverSent")}
                  {stream.waiting > 0 && ` · ${t("waiting", { count: stream.waiting })}`}
                </>
              }
              actions={
                <>
                  <Button
                    size="sm"
                    icon={<Send className="flip size-3.5" />}
                    busy={test.isPending}
                    onClick={() => test.mutate({ stream: stream.id })}
                  >
                    {t("test")}
                  </Button>
                  <IconButton
                    label={t(stream.paused ? "resume" : "pause", { name: stream.name })}
                    icon={stream.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
                    onClick={() => pause.mutate({ stream: stream.id, body: { paused: !stream.paused } })}
                  />
                  <Button size="sm" onClick={() => start(stream)}>
                    {common("edit")}
                  </Button>
                  <IconButton
                    label={t("remove", { name: stream.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => setRemoving(stream)}
                  />
                </>
              }
            >
              {stream.lastError && <Notice tone="bad">{stream.lastError}</Notice>}
            </RecordCard>
          ))}
        </>
      )}
      {open && (
        <Dialog open wide onClose={close} title={current?.name ?? t("new")} description={t("newText")}>
          <KindForm
            kinds={streamSettings}
            kindName={(kind) => t(`kinds.${kind}`)}
            of="stream"
            current={current}
            onClose={close}
            busy={create.isPending || update.isPending}
            error={create.error ?? update.error}
            onSubmit={({ kind, name, settings }) =>
              current
                ? update.mutate({ stream: current.id, body: { name, settings } })
                : create.mutate({ body: { kind, name, settings } })
            }
          />
        </Dialog>
      )}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ stream: removing.id })}
        />
      )}
    </>
  );
}

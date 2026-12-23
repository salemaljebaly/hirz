"use client";
import { contract } from "@hirz/contracts";
import { OctagonX } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Badge, Notice, Skeleton, type Tone } from "@/components/ui/parts";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates, useNumbers } from "@/lib/format";
import { useProject } from "@/lib/project";
import { Playback } from "./playback";
import { type Session, SessionState } from "./sessions";

const tones: Record<Exclude<Session["credential"], "none">, Tone> = {
  changing: "info",
  changed: "good",
  failed: "bad",
};

/** One session: who, why, how it ended, and everything that happened in it. */
export function SessionDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations("accounts");
  const text = useErrorText();
  const project = useProject();
  const { full, day } = useDates();
  const { count, size } = useNumbers();
  const at = { project: project.slug, session: id };
  const { data: one, error } = useApi(contract.accountSessions.get, at, {
    refetchInterval: (now) => (now?.state === "active" || now?.credential === "changing" ? 2000 : false),
  });
  const end = useChange(contract.accountSessions.end);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <bdi>{one?.account.name ?? t("session")}</bdi>
          {one && <SessionState of={one} />}
        </span>
      }
    >
      {error && !one ? (
        <Notice tone="bad">{text(error)}</Notice>
      ) : !one ? (
        <Skeleton className="h-48 rounded-lg" />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
            <dt className="text-muted">{t("who")}</dt>
            <dd>
              <bdi>{one.who.name}</bdi>
            </dd>
            {one.reason && (
              <>
                <dt className="text-muted">{t("reason")}</dt>
                <dd>
                  <bdi>{one.reason}</bdi>
                </dd>
              </>
            )}
            <dt className="text-muted">{t("started")}</dt>
            <dd>{full(one.startedAt)}</dd>
            {one.endedAt && (
              <>
                <dt className="text-muted">{t("ended")}</dt>
                <dd>
                  {full(one.endedAt)}
                  {one.ended?.by && one.ended.why === "stopped" && (
                    <>
                      {" · "}
                      <bdi>{one.ended.by}</bdi>
                    </>
                  )}
                </dd>
              </>
            )}
            {one.credential !== "none" && (
              <>
                <dt className="text-muted">{t("credential")}</dt>
                <dd>
                  <Badge tone={tones[one.credential]}>{t(`credentials.${one.credential}`)}</Badge>
                </dd>
              </>
            )}
            <dt className="text-muted">{t("recorded")}</dt>
            <dd>
              {one.recorded ? size(one.bytes) : t("gone")}
              {one.commands > 0 && ` · ${t("commands", { count: one.commands })}`}
              {one.refused > 0 && ` · ${t("refused", { count: one.refused })}`}
              {one.recorded && one.keepUntil && ` · ${t("keptUntil", { day: day(one.keepUntil) })}`}
            </dd>
          </dl>
          {one.state === "active" && (one.mine || project.can("sessions.manage")) && (
            <Button
              look="danger"
              className="justify-self-start"
              icon={<OctagonX className="size-4" />}
              busy={end.isPending}
              onClick={() => end.mutate(at)}
            >
              {t(one.mine ? "end" : "stop")}
            </Button>
          )}
          {one.recorded && (one.mine || project.can("sessions.read")) && (
            <Playback session={one} label={t("playOf", { name: one.account.name, count: count(one.streams) })} />
          )}
        </div>
      )}
    </Dialog>
  );
}

"use client";
import { type AccountSessionEnd, type Answer, accountKinds, contract } from "@hirz/contracts";
import { CircleDot, Eye, LogOut, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog } from "@/components/ui/dialog";
import { Badge, Empty, Page, Skeleton } from "@/components/ui/parts";
import { Pairs } from "@/components/ui/record";
import { call, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { wordsFor } from "@/lib/settings-fields";
import { Editor } from "./editor";
import type { Account } from "./form";
import { RemoteScreen } from "./screen";
import { TerminalScreen } from "./terminal";

type Start = Answer<typeof contract.accountSessions.start>;
export type Started = Start & { account: Account };

/** Why a session ended, in words. What is not one of the usual reasons is a sentence already. */
export function useEndWords() {
  const t = useTranslations("accounts");
  return (why: string) =>
    why === "lost" ? t("lost") : why.startsWith("ended:") ? t(`ends.${why.slice(6) as AccountSessionEnd}`) : why;
}

/** A session in this page. It ends when somebody ends it or goes elsewhere. */
export function LiveSession({ account, session, token, onClose }: Started & { onClose: () => void }) {
  const t = useTranslations("accounts");
  const words = useEndWords();
  const project = useProject();
  const { ago, full } = useDates();
  const { shape, title } = accountKinds[account.kind];
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState<string>();
  const [showing, setShowing] = useState(false);
  /** A line that was cut may be opened again, as long as the session runs. */
  const [round, setRound] = useState(0);
  const ended = useRef(false);
  const end = useChange(contract.accountSessions.end, {
    onDone: () => {
      ended.current = true;
      onClose();
    },
  });
  const at = useRef({ project: project.slug, session: session.id });
  useEffect(
    () => () => {
      // Whoever goes elsewhere ends it. After the button there is nothing left to end.
      if (!ended.current) call(contract.accountSessions.end, at.current).catch(() => undefined);
    },
    [],
  );
  const near = {
    token,
    onReady: () => setReady(true),
    onOver: (why: string) => {
      setReady(false);
      setOver(why);
    },
  };
  const leave = (
    <Button
      look="danger"
      icon={<LogOut className="size-4 rtl:-scale-x-100" />}
      busy={end.isPending}
      onClick={() => end.mutate(at.current)}
    >
      {t("end")}
    </Button>
  );
  return (
    <Page
      title={
        <span className="flex flex-wrap items-center gap-2">
          <bdi>{account.name}</bdi>
          <Badge>{title}</Badge>
          {!over && (
            <Badge tone="bad">
              <CircleDot className="size-3" aria-hidden />
              {t("recording")}
            </Badge>
          )}
        </span>
      }
      description={!over && <span title={full(session.endsAt)}>{t("endsBy", { when: ago(session.endsAt) })}</span>}
      actions={
        !over && (
          <>
            {account.template.show && (
              <Button icon={<Eye className="size-4" />} onClick={() => setShowing(true)}>
                {t("show")}
              </Button>
            )}
            {leave}
          </>
        )
      }
    >
      {over ? (
        <Empty
          icon={<LogOut />}
          title={words(over)}
          action={
            <>
              {over === "lost" && (
                <Button
                  look="primary"
                  icon={<RotateCcw className="size-4" />}
                  onClick={() => {
                    setOver(undefined);
                    setRound(round + 1);
                  }}
                >
                  {t("connectAgain")}
                </Button>
              )}
              <Button onClick={onClose}>{t("back")}</Button>
            </>
          }
        >
          {t("isRecorded")}
        </Empty>
      ) : (
        <div className="relative">
          <span role="status" className="sr-only">
            {t(ready ? "connected" : "connecting")}
          </span>
          {!ready && <Skeleton className="absolute inset-0 z-10 min-h-80 rounded-xl" />}
          {shape === "terminal" ? (
            <TerminalScreen key={round} {...near} />
          ) : shape === "screen" ? (
            <RemoteScreen key={round} {...near} />
          ) : (
            <Editor key={round} kind={account.kind} {...near} />
          )}
        </div>
      )}
      {showing && <Credential session={session.id} onClose={() => setShowing(false)} />}
    </Page>
  );
}

/** Whoever sees it knows it, so it is changed after the session. That is said before. */
function Credential({ session, onClose }: { session: string; onClose: () => void }) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const fields = useTranslations("fields");
  const project = useProject();
  const show = useChange(contract.accountSessions.credential);
  const nameOf = (field: string) => {
    const key = wordsFor("lease", field).find((one) => fields.has(`labels.${one}` as "labels.url"));
    return key ? fields(`labels.${key}` as "labels.url") : field;
  };
  if (!show.data)
    return (
      <Confirm
        open
        calm
        onClose={onClose}
        title={t("show")}
        description={t("showText")}
        action={t("show")}
        busy={show.isPending}
        onConfirm={() => show.mutate({ project: project.slug, session })}
      />
    );
  return (
    <Dialog open wide onClose={onClose} title={t("show")} description={t("shownText")}>
      <Pairs
        items={Object.entries(show.data.fields).map(([name, { value }]) => ({
          name: nameOf(name),
          value: <CopyBlock value={value} label={common("copyOne", { name: nameOf(name) })} />,
        }))}
      />
    </Dialog>
  );
}

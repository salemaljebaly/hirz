"use client";
import type { AccountKind } from "@hirz/contracts";
import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { useNumbers } from "@/lib/format";
import { AnswerOf, type Said } from "./answers";
import { openStream, type SessionStream, useBox } from "./stream";

/** Something to begin with, in the language of each. */
const samples: Partial<Record<AccountKind, string>> = {
  mongodb: '{ "listCollections": 1, "nameOnly": true }',
  redis: "INFO server",
  oracledb: "select * from user_tables",
  mssql: "select name from sys.tables",
  mysql: "show tables",
  clickhouse: "show tables",
  snowflake: "show tables",
};
const usual = "select * from information_schema.tables limit 20";
type Asked = { run: number; text: string; said?: Said & { ms: number } };

/** Statements, one after the other, on one connection. So a transaction lasts from one to the next. */
export function Editor({
  kind,
  token,
  onReady,
  onOver,
}: {
  kind: AccountKind;
  token: string;
  onReady: () => void;
  onOver: (why: string) => void;
}) {
  const t = useTranslations("accounts");
  const { count } = useNumbers();
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<Asked[]>([]);
  const stream = useRef<SessionStream>(undefined);
  /** What was typed faster than the connection came up, or `true` once it is up. */
  const early = useRef<(() => void) | true>(undefined);
  const box = useBox<HTMLFormElement>(() => {
    const opened = openStream(
      { token, way: "statements" },
      {
        hear({ ready, run, ...said }) {
          if (ready) {
            if (typeof early.current === "function") early.current();
            early.current = true;
            onReady();
          } else
            setAsked((now) => now.map((one) => (one.run === run ? { ...one, said: said as Asked["said"] & {} } : one)));
        },
        over: onOver,
      },
    );
    stream.current = opened;
    return opened.close;
  });
  const busy = asked.some(({ said }) => !said);
  const run = () => {
    if (!text.trim() || busy) return;
    const number = (asked.at(-1)?.run ?? 0) + 1;
    // The oldest answers go, because a page with thousands of tables gets slow.
    setAsked((now) => [...now.slice(-49), { run: number, text }]);
    const send = () => stream.current?.say({ run: number, text });
    if (early.current === true) send();
    else early.current = send;
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <form
        ref={box}
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <Textarea
          aria-label={t("statement")}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            run();
          }}
          placeholder={samples[kind] ?? usual}
          rows={6}
          dir="ltr"
          spellCheck={false}
          autoCapitalize="off"
          className="font-mono text-[13px]"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] text-muted">{t("runHint")}</span>
          <Button
            type="submit"
            look="primary"
            busy={busy}
            disabled={!text.trim()}
            icon={<Play className="size-4 rtl:-scale-x-100" />}
          >
            {t("run")}
          </Button>
        </div>
      </form>
      <ol className="grid grid-cols-[minmax(0,1fr)] gap-5" aria-label={t("answers")} aria-live="polite">
        {asked.toReversed().map((one) => (
          <li key={one.run} className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <div className="flex items-start justify-between gap-3">
              <button
                type="button"
                dir="ltr"
                title={t("again")}
                onClick={() => setText(one.text)}
                className="line-clamp-3 min-w-0 rounded text-start font-mono text-[13px] whitespace-pre-wrap hover:underline"
              >
                {one.text}
              </button>
              {one.said && (
                <span className="text-[13px] whitespace-nowrap text-muted">
                  {t("took", { ms: count(one.said.ms) })}
                </span>
              )}
            </div>
            {one.said ? <AnswerOf said={one.said} /> : <p className="text-muted">{t("working")}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

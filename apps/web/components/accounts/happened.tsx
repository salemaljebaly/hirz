"use client";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { AnswerOf, NotPassed, type Said } from "./answers";
import { type Seen, textOf } from "./frames";

export const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:` : ""}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
};
const shown = new Set(["command", "request", "refused", "answer", "error"]);
const step = 100;

/** The commands and requests of a connection, with what came back where that is readable. */
export function HappenedList({ frames }: { frames: Seen[] }) {
  const t = useTranslations("accounts");
  const [most, setMost] = useState(step);
  const lines = useMemo(() => frames.filter(({ kind }) => shown.has(kind)), [frames]);
  if (!lines.length) return <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("nothingYet")}</p>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <ol className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {lines.slice(0, most).map((one, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: what happened does not change its order
          <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
            <span dir="ltr" className="pt-0.5 font-mono text-[12px] text-muted">
              {clock(one.at)}
            </span>
            <Line of={one} />
          </li>
        ))}
      </ol>
      {lines.length > most && (
        <Button size="sm" look="ghost" className="justify-self-center" onClick={() => setMost(most + step)}>
          {t("showMore")}
        </Button>
      )}
    </div>
  );
}

function Line({ of: { kind, data } }: { of: Seen }) {
  const t = useTranslations("accounts");
  const text = textOf(data);
  if (kind === "command")
    return (
      <code dir="ltr" className="text-start font-mono text-[13px] font-medium break-all whitespace-pre-wrap">
        {text}
      </code>
    );
  if (kind === "request") {
    const { method, url } = JSON.parse(text) as { method: string; url: string };
    return (
      <code dir="ltr" className="text-start font-mono text-[13px] font-medium break-all">
        {method} {url}
      </code>
    );
  }
  if (kind === "refused") return <NotPassed why={text} />;
  if (kind === "error") return <AnswerOf said={{ error: text }} />;
  const said = text.startsWith("{") ? (JSON.parse(text) as Said) : undefined;
  return said ? (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <AnswerOf said={said} />
    </div>
  ) : (
    <span className="text-[13px] text-muted">{t("answered", { code: text })}</span>
  );
}

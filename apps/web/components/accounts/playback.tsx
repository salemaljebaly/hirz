"use client";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useErrorText } from "@/lib/api";
import { type Seen, useFrames } from "./frames";
import { HappenedList } from "./happened";
import { Player } from "./player";
import type { Session } from "./sessions";

type Stream = { number: number; sort: "terminal" | "screen" | "list"; frames: Seen[] };
/** Each connection by itself. What it looked like is told by what was recorded. */
function streamsOf(frames: Seen[]): Stream[] {
  const all = new Map<number, Seen[]>();
  for (const frame of frames) {
    const own = all.get(frame.stream);
    if (own) own.push(frame);
    else all.set(frame.stream, [frame]);
  }
  return [...all].map(([number, frames]) => {
    const kinds = new Set(frames.map(({ kind }) => kind));
    const sort = kinds.has("screen") ? "screen" : kinds.has("size") ? "terminal" : "list";
    return { number, sort, frames };
  });
}

export function Playback({ session, label }: { session: Session; label: string }) {
  const t = useTranslations("accounts");
  const text = useErrorText();
  const { frames, state, error, more } = useFrames(session.id, session.state === "active");
  const [chosen, setChosen] = useState<number>();
  const streams = useMemo(() => streamsOf(frames), [frames]);
  const stream = streams.find(({ number }) => number === chosen) ?? streams[0];
  if (error) return <Notice tone="bad">{text(error)}</Notice>;
  if (!stream)
    return state === "loading" ? (
      <Skeleton className="h-64 rounded-xl" />
    ) : (
      <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("nothingYet")}</p>
    );
  return (
    <section aria-label={label} className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {streams.length > 1 && (
        <Select
          label={t("connection")}
          className="w-56"
          value={String(stream.number)}
          onChange={(next) => setChosen(Number(next))}
          options={streams.map(({ number }, index) => ({
            value: String(number),
            label: t("connectionOf", { number: String(index + 1), count: String(streams.length) }),
          }))}
        />
      )}
      {stream.sort === "list" ? (
        <HappenedList frames={stream.frames} />
      ) : (
        <Player
          key={stream.number}
          sort={stream.sort}
          frames={stream.frames}
          follows={session.state === "active" && state !== "large"}
        />
      )}
      {state === "large" && (
        <Notice tone="info" action={<Button onClick={more}>{t("loadMore")}</Button>}>
          {t("large")}
        </Notice>
      )}
    </section>
  );
}

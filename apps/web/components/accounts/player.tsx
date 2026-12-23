"use client";
import { Pause, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { draw, isWhole } from "./canvas";
import { type Seen, textOf } from "./frames";
import { clock } from "./happened";
import { makeTerminal } from "./xterm";

const speeds = ["1", "2", "4", "8"] as const;
/** Longer than this nobody wants to look at a screen on which nothing happens. */
const pause = 1500;
const seen = new Set(["out", "error", "size", "screen"]);

/** Something that shows frames, one after the other, and can begin again. */
type Surface = { show(frame: Seen): unknown; clear(): void; close(): void };
const numbers = (frame: Seen) => textOf(frame.data).split("x").map(Number) as [number, number];
async function terminalIn(box: HTMLElement): Promise<Surface> {
  const terminal = await makeTerminal({ fontSize: 12, readOnly: true });
  terminal.open(box);
  // Nobody types into a recording.
  terminal.textarea!.tabIndex = -1;
  return {
    show(frame) {
      if (frame.kind === "size") terminal.resize(...numbers(frame));
      else terminal.write(frame.data);
    },
    clear: () => terminal.reset(),
    close: () => terminal.dispose(),
  };
}
function screenIn(box: HTMLElement): Surface {
  const canvas = document.createElement("canvas");
  canvas.className = "mx-auto block max-h-[calc(40vh-1.25rem)] max-w-full";
  box.append(canvas);
  return {
    show(frame) {
      if (frame.kind !== "size") return draw(canvas, frame.data);
      [canvas.width, canvas.height] = numbers(frame);
    },
    clear: () => canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height),
    close: () => canvas.remove(),
  };
}

/** When each frame is shown. Pauses are cut short when somebody wants that. */
function timesOf(frames: Seen[], short: boolean) {
  let at = 0;
  let before = frames[0]?.at ?? 0;
  return frames.map((frame) => {
    const gap = Math.max(0, frame.at - before);
    before = frame.at;
    at += short ? Math.min(gap, pause) : gap;
    return at;
  });
}

export function Player({
  frames: all,
  sort,
  follows,
}: {
  frames: Seen[];
  sort: "terminal" | "screen";
  /** The session still runs, so the newest is the most interesting. */
  follows: boolean;
}) {
  const t = useTranslations("accounts");
  const frames = useMemo(() => all.filter(({ kind }) => seen.has(kind)), [all]);
  const [short, setShort] = useState(true);
  const times = useMemo(() => timesOf(frames, short), [frames, short]);
  const length = times.at(-1) ?? 0;
  const [at, setAt] = useState(0);
  const [plays, setPlays] = useState(true);
  const [speed, setSpeed] = useState<(typeof speeds)[number]>("1");
  const box = useRef<HTMLDivElement>(null);
  const surface = useRef<Surface>(undefined);
  const [ready, setReady] = useState(false);
  /** How many frames are on the surface. */
  const done = useRef(0);
  const work = useRef<Promise<unknown>>(Promise.resolve());
  const through = at >= length;
  const position = follows && plays ? length : Math.min(at, length);

  useEffect(() => {
    let gone = false;
    const made = sort === "terminal" ? terminalIn(box.current!) : Promise.resolve(screenIn(box.current!));
    void made.then((one) => {
      if (gone) return one.close();
      surface.current = one;
      done.current = 0;
      setReady(true);
    });
    return () => {
      gone = true;
      surface.current?.close();
      surface.current = undefined;
    };
  }, [sort]);

  useEffect(() => {
    if (!plays || follows || !ready || through) return;
    let last = performance.now();
    let next = requestAnimationFrame(function tick(now) {
      setAt((before) => Math.min(length, before + (now - last) * Number(speed)));
      last = now;
      next = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(next);
  }, [plays, follows, ready, speed, length, through]);

  useEffect(() => {
    const one = surface.current;
    if (!one || !ready) return;
    const wanted = times.findLastIndex((time) => time <= position) + 1;
    if (wanted < done.current) {
      done.current = 0;
      work.current = work.current.then(() => one.clear());
    }
    if (sort === "screen" && wanted - done.current > 20) {
      // Whatever a whole picture covers does not have to be drawn before it.
      const size = frames.findLast(({ kind }, index) => index < wanted && kind === "size");
      const [width, height] = size ? numbers(size) : [Infinity, Infinity];
      const whole = frames.findLastIndex(
        ({ kind, data }, index) => index < wanted && kind === "screen" && isWhole({ width, height }, data),
      );
      if (whole > done.current) {
        if (size) work.current = work.current.then(() => one.show(size));
        done.current = whole;
      }
    }
    for (; done.current < wanted; done.current++) {
      const frame = frames[done.current]!;
      work.current = work.current.then(() => one.show(frame)).catch(() => undefined);
    }
  }, [position, frames, times, ready, sort]);

  const again = through && !follows;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <section
        dir="ltr"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls has to be reached with the keyboard
        tabIndex={0}
        aria-label={t("picture")}
        className="max-h-[40vh] overflow-auto rounded-xl border border-line bg-surface p-2"
      >
        <div ref={box} />
      </section>
      <div className="flex flex-wrap items-center gap-3">
        <IconButton
          look="secondary"
          label={t(plays && !again ? "pause" : "play")}
          icon={plays && !again ? <Pause className="size-4" /> : <Play className="size-4 rtl:-scale-x-100" />}
          onClick={() => {
            if (follows && plays) setAt(length);
            if (again) setAt(0);
            setPlays(again || !plays);
          }}
        />
        <input
          type="range"
          aria-label={t("position")}
          aria-valuetext={clock(position)}
          min={0}
          max={Math.max(1, Math.ceil(length))}
          value={Math.round(position)}
          onChange={(event) => {
            setAt(Number(event.target.value));
            if (follows) setPlays(false);
          }}
          className="min-w-40 grow accent-(--strong)"
        />
        <span dir="ltr" className="font-mono text-[12px] text-muted">
          {clock(position)} / {clock(length)}
        </span>
        {!follows && (
          <>
            <Select
              label={t("speed")}
              className="w-20"
              value={speed}
              onChange={setSpeed}
              options={speeds.map((value) => ({ value, label: `${value}×` }))}
            />
            <Checkbox label={t("short")} checked={short} onCheckedChange={(next) => setShort(next === true)} />
          </>
        )}
      </div>
    </div>
  );
}

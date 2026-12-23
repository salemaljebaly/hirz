"use client";
import { Maximize, Power } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { draw } from "./canvas";
import { keyOf } from "./keys";
import { openStream, type SessionStream, useBox } from "./stream";

const security = ["ControlLeft", "AltLeft", "Delete"];
/** The screen of a Windows server. Keys and clicks go there, and pictures of what changed come back. */
export function RemoteScreen({
  token,
  onReady,
  onOver,
}: {
  token: string;
  onReady: () => void;
  onOver: (why: string) => void;
}) {
  const t = useTranslations("accounts");
  const stream = useRef<SessionStream>(undefined);
  const send = (...input: object[]) => stream.current?.say({ input });
  const canvas = useBox<HTMLCanvasElement>((canvas) => {
    const width = Math.round(canvas.parentElement!.clientWidth);
    const height = Math.max(600, Math.round(innerHeight - 240));
    let drawn: Promise<unknown> = Promise.resolve();
    const opened = openStream(
      { token, way: "screen", size: { width, height } },
      {
        hear({ ready, width, height }) {
          if (!ready) return;
          canvas.width = Number(width);
          canvas.height = Number(height);
          onReady();
          canvas.focus();
        },
        // One after the other, because a small change must not come before the picture under it.
        bytes(bytes) {
          drawn = drawn
            .then(() => draw(canvas, bytes))
            .catch(() => undefined)
            .then(() => opened.say({ took: 1 }));
        },
        over: onOver,
      },
    );
    stream.current = opened;

    /** A picture may be shown smaller than it is. */
    const placeOf = (event: MouseEvent): [number, number] => {
      const box = canvas.getBoundingClientRect();
      return [
        Math.round(((event.clientX - box.left) * canvas.width) / box.width),
        Math.round(((event.clientY - box.top) * canvas.height) / box.height),
      ];
    };
    let moved: [number, number] | undefined;
    const move = (event: PointerEvent) => {
      // Once for each picture of the screen is as often as anybody can see it.
      if (!moved)
        requestAnimationFrame(() => {
          send({ move: moved });
          moved = undefined;
        });
      moved = placeOf(event);
    };
    const button = (down: boolean) => (event: PointerEvent) => {
      event.preventDefault();
      canvas.focus();
      if (down) canvas.setPointerCapture(event.pointerId);
      send({ move: placeOf(event) }, { button: [event.button, down] });
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const steps = (delta: number) => Math.max(-255, Math.min(255, Math.round(-delta)));
      if (event.deltaY) send({ wheel: [steps(event.deltaY), true] });
      if (event.deltaX) send({ wheel: [-steps(event.deltaX), false] });
    };
    const key = (down: boolean) => (event: KeyboardEvent) => {
      const code = keyOf(event.code);
      if (code === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      send({ key: [code, down] });
    };
    /** Whoever leaves with Alt+Tab would otherwise leave Alt pressed there. */
    const release = () => send("release" as unknown as object);
    const listeners: [string, (event: never) => void][] = [
      ["pointermove", move],
      ["pointerdown", button(true)],
      ["pointerup", button(false)],
      ["wheel", wheel],
      ["keydown", key(true)],
      ["keyup", key(false)],
      ["blur", release],
      ["contextmenu", (event: Event) => event.preventDefault()],
    ];
    for (const [name, listener] of listeners)
      canvas.addEventListener(name, listener as EventListener, { passive: false });
    return () => {
      for (const [name, listener] of listeners) canvas.removeEventListener(name, listener as EventListener);
      opened.close();
    };
  });
  return (
    <div className="grid gap-3">
      <div dir="ltr" className="overflow-hidden rounded-xl border border-line bg-sunken">
        {/* The keyboard goes to the server as long as the picture has the focus. */}
        {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: it is a program of its own that takes every key */}
        <canvas
          ref={canvas}
          tabIndex={0}
          role="application"
          aria-label={t("screen")}
          className="mx-auto block max-h-[calc(100vh-15rem)] max-w-full touch-none -outline-offset-2 [&:fullscreen]:max-h-none"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={<Power className="size-3.5" />}
          onClick={() =>
            send(
              ...security.map((code) => ({ key: [keyOf(code), true] })),
              ...security.toReversed().map((code) => ({ key: [keyOf(code), false] })),
            )
          }
        >
          {t("security")}
        </Button>
        <Button
          size="sm"
          icon={<Maximize className="size-3.5" />}
          onClick={() => {
            void canvas.current?.requestFullscreen();
            canvas.current?.focus();
          }}
        >
          {t("full")}
        </Button>
      </div>
    </div>
  );
}

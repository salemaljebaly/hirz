"use client";
import { FitAddon } from "@xterm/addon-fit";
import { useTranslations } from "next-intl";
import { openStream, useBox } from "./stream";
import { makeTerminal } from "./xterm";

/** The terminal of a server. Whoever types in it is at the server, and what passes is recorded. */
export function TerminalScreen({
  token,
  onReady,
  onOver,
}: {
  token: string;
  onReady: () => void;
  onOver: (why: string) => void;
}) {
  const t = useTranslations("accounts");
  const box = useBox<HTMLDivElement>((box) => {
    let gone = false;
    let end = () => {};
    makeTerminal()
      .then((terminal) => {
        if (gone) return terminal.dispose();
        const fit = new FitAddon();
        terminal.loadAddon(fit);
        terminal.open(box);
        terminal.textarea?.setAttribute("aria-label", t("terminal"));
        fit.fit();
        const size = () => ({ columns: terminal.cols, rows: terminal.rows });
        const stream = openStream(
          { token, way: "terminal", size: size() },
          {
            hear({ ready }) {
              if (!ready) return;
              onReady();
              terminal.focus();
            },
            // Only what is on the screen counts as taken, so a flood waits at the server.
            bytes: (bytes) => terminal.write(bytes, () => stream.say({ took: bytes.length })),
            over: onOver,
          },
        );
        const encoder = new TextEncoder();
        terminal.onData((text) => stream.write(encoder.encode(text)));
        terminal.onBinary((text) => stream.write(Uint8Array.from(text, (letter) => letter.charCodeAt(0))));
        terminal.onResize(() => stream.say({ size: size() }));
        const watch = new ResizeObserver(() => fit.fit());
        watch.observe(box);
        end = () => {
          watch.disconnect();
          stream.close();
          terminal.dispose();
        };
      })
      .catch((error: Error) => onOver(error.message));
    return () => {
      gone = true;
      end();
    };
  });
  return (
    <div dir="ltr" className="h-[calc(100vh-15rem)] min-h-80 rounded-xl border border-line bg-surface p-3">
      <div ref={box} className="h-full overflow-hidden" />
    </div>
  );
}

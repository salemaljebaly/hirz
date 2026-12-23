"use client";
import { useEffect, useEffectEvent, useRef } from "react";

export type Way = "terminal" | "statements" | "screen";
type Said = Record<string, unknown> & { ready?: true; end?: string };
type Size = { columns: number; rows: number } | { width: number; height: number };
export type SessionStream = { say: (what: object) => void; write: (bytes: Uint8Array<ArrayBuffer>) => void };

/** One connection of a session. Bytes are what the other side sends, everything else is JSON. */
export function openStream(
  { token, way, size }: { token: string; way: Way; size?: Size },
  near: { hear: (said: Said) => void; bytes?: (bytes: Uint8Array<ArrayBuffer>) => void; over: (why: string) => void },
): SessionStream & { close: () => void } {
  const url = new URL("/v1/session-stream", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({
    way,
    ...Object.fromEntries(Object.entries(size ?? {}).map(([name, value]) => [name, String(value)])),
  }).toString();
  // The token stands where no log writes it down.
  const socket = new WebSocket(url, ["hirz", token]);
  socket.binaryType = "arraybuffer";
  let why = "";
  let done = false;
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (done) return;
    if (typeof data !== "string") return near.bytes?.(new Uint8Array(data));
    const said = JSON.parse(data) as Said;
    if (said.end) why = said.end;
    else near.hear(said);
  };
  socket.onclose = ({ code }) => {
    if (done) return;
    done = true;
    near.over(why || (code === 1000 ? "ended:closed" : "lost"));
  };
  const send = (what: string | Uint8Array<ArrayBuffer>) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(what);
  };
  return {
    say: (what) => send(JSON.stringify(what)),
    write: send,
    close() {
      done = true;
      socket.close(1000);
    },
  };
}

/** Calls `make` once the box is on the page, and what it gives back when the box goes. */
export function useBox<T extends HTMLElement>(make: (box: T) => () => void) {
  const ref = useRef<T>(null);
  const begin = useEffectEvent(make);
  useEffect(() => (ref.current ? begin(ref.current) : undefined), []);
  return ref;
}

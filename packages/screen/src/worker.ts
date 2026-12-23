import type { Given, Input } from "./module";
import { type Place, type ScreenSession, screenSession } from "./session";

/** Pictures take time to make. In a thread of its own nobody else waits for them. */
export type ToScreen = { at: Place; given: Given } | { input: Input[] } | { took: number } | { close: true };
declare const self: Worker;
let session: Promise<ScreenSession> | undefined;
self.onmessage = async ({ data }: MessageEvent<ToScreen>) => {
  if ("at" in data) {
    session = screenSession(data.at, data.given, (said) => self.postMessage(said));
    return;
  }
  const there = await session;
  if ("input" in data) there?.input(data.input);
  else if ("took" in data) there?.took(data.took);
  else there?.close();
};

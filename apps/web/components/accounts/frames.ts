"use client";
import { contract, type Frame } from "@hirz/contracts";
import { useEffect, useState } from "react";
import { call } from "@/lib/api";
import { useProject } from "@/lib/project";

/** As many bytes as a page can hold without getting slow. What comes after is fetched when somebody asks. */
const most = 64 * 1024 * 1024;
export type Seen = Omit<Frame, "data"> & { data: Uint8Array<ArrayBuffer> };
export const bytesOf = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
export const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** What happened in a session, part by part. While it runs, what is new comes every second. */
export function useFrames(session: string, live: boolean) {
  const project = useProject();
  const [frames, setFrames] = useState<Seen[]>([]);
  const [state, setState] = useState<"loading" | "following" | "over" | "large">("loading");
  const [error, setError] = useState<unknown>();
  const [allowed, setAllowed] = useState(most);
  const [from, setFrom] = useState({ after: 0, size: 0 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: where it goes on is read when it goes on
  useEffect(() => {
    let gone = false;
    (async () => {
      let { after, size } = from;
      setState("loading");
      while (!gone) {
        const part = await call(contract.accountSessions.recording, {
          project: project.slug,
          session,
          query: { after, live: String(live) },
        });
        if (gone) return;
        const next = part.frames.map(({ data, ...rest }) => ({ ...rest, data: bytesOf(data) }));
        size += next.reduce((sum, { data }) => sum + data.length, 0);
        if (next.length) setFrames((now) => [...now, ...next]);
        const waits = part.last === after;
        after = part.last;
        if (part.over) return setState("over");
        if (size > allowed) {
          setFrom({ after, size });
          return setState("large");
        }
        if (waits) {
          setState("following");
          await new Promise((done) => setTimeout(done, 1000));
        }
      }
    })().catch((error) => !gone && setError(error));
    return () => {
      gone = true;
    };
  }, [project.slug, session, allowed]);
  return { frames, state, error, more: () => setAllowed(allowed + most) };
}

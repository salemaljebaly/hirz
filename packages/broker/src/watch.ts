import { Transform } from "node:stream";
import type { FrameKind } from "@hirz/contracts";
import type { Judge } from "./commands";
import type { Place } from "./http";

/** When it gives a promise, whoever sent this waits for it before the next. */
export type Track = (kind: FrameKind, data: string | Uint8Array) => Promise<void> | undefined;
/** Writes one connection down, in its order, and says which commands do not pass. */
export type Watch = { judge: Judge; track: Track };
export type Local = { status: number; headers: Record<string, string>; body: string };
/** The same for requests, of which each has a place of its own. */
export type Requests = {
  /** An error in the words that the program of that service can read. */
  says?: (status: number, message: string) => object;
  /** Bodies are read before anything else, because the command is in them. */
  reads?: boolean;
  /** The answer is what the command is called, and who watches it. */
  begin(request: { method: string; url: string; body?: Buffer | undefined }): Promise<Watch & { command: string }>;
  /** An answer that comes from here, and not from over there. */
  answer?(at: Place, path: string, body: () => Promise<Buffer>): Promise<Local | undefined>;
};

/** Lets everything pass, and writes it down first. */
export const witness = (track: Track, kind: FrameKind) =>
  new Transform({
    transform(part, _, next) {
      const wait = track(kind, part);
      if (wait) void wait.then(() => next(null, part));
      else next(null, part);
    },
  });

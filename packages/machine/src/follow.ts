import type { Answer, contract } from "@hirz/contracts";

export type LiveEvent = Answer<typeof contract.events.list>["items"][number];
/** Reads server-sent events. An id without data only says where to go on. */
export async function* readEvents(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(part, { stream: true });
    const blocks = text.split("\n\n");
    text = blocks.pop()!;
    for (const block of blocks) {
      let id: string | undefined;
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("id: ")) id = line.slice(4);
        if (line.startsWith("data: ")) data += line.slice(6);
      }
      yield { id, event: data ? (JSON.parse(data) as LiveEvent) : undefined };
    }
  }
}

/**
 * Calls `happened` for every event until `signal` ends it. A lost connection
 * is opened again where it stopped. `connected` is called each time it
 * stands, because whoever listens for the first time has to look once.
 */
export async function follow(options: {
  open: (last: string | undefined, signal: AbortSignal) => Promise<Response>;
  happened: (event: LiveEvent) => void;
  connected?: () => void;
  failed?: (error: unknown) => void;
  signal: AbortSignal;
}) {
  const { open, happened, connected, failed, signal } = options;
  let last: string | undefined;
  let failures = 0;
  while (!signal.aborted) {
    const own = new AbortController();
    const stop = () => own.abort();
    signal.addEventListener("abort", stop, { once: true });
    // The server says something every twenty seconds. Silence means that the connection is dead.
    let quiet = setTimeout(stop, 60_000);
    try {
      const response = await open(last, own.signal);
      connected?.();
      for await (const { id, event } of readEvents(response.body!)) {
        clearTimeout(quiet);
        quiet = setTimeout(stop, 60_000);
        failures = 0;
        if (event) happened(event);
        last = id ?? last;
      }
    } catch (error) {
      if (!signal.aborted) failed?.(error);
      failures++;
    } finally {
      clearTimeout(quiet);
      signal.removeEventListener("abort", stop);
      stop();
    }
    if (signal.aborted) return;
    const wait = Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)) * (0.5 + Math.random() / 2);
    await new Promise<void>((done) => {
      const go = () => {
        clearTimeout(timer);
        done();
      };
      const timer = setTimeout(go, wait);
      signal.addEventListener("abort", go, { once: true });
    });
  }
}

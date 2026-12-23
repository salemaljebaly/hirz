import { ApiError } from "@hirz/contracts";

const waiting = new Set<Promise<void>>();
/**
 * Writes to whoever reads, and is done when they have taken it. A pipe holds
 * a few kilobytes only: what Bun.write sends to a full one arrives twice (Bun
 * 1.5.0), and what waits when the program ends does not arrive at all.
 */
export function put(to: "stdout" | "stderr", part: string | Uint8Array): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  // Somebody who stops reading, such as `head`, has seen enough.
  process[to].write(part, () => resolve());
  waiting.add(promise);
  return promise.finally(() => waiting.delete(promise));
}
/** Ends the program after everything was read. */
export async function end(code: number): Promise<never> {
  while (waiting.size) await Promise.all(waiting);
  process.exit(code);
}

/** What a script can rely on: these numbers never change their meaning. */
export const exits = {
  ok: 0,
  failed: 1,
  usage: 2,
  notSignedIn: 3,
  notAllowed: 4,
  notFound: 5,
  conflict: 6,
  unavailable: 7,
} as const;

export class Stop extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly exit: number,
    readonly hint?: string,
  ) {
    super(message);
  }
}
export const usage = (message: string) => new Stop(message, "usage", exits.usage);

export function exitOf(error: unknown): number {
  if (error instanceof Stop) return error.exit;
  if (!(error instanceof ApiError)) return exits.failed;
  if (error.status === 401) return exits.notSignedIn;
  if (error.status === 403) return exits.notAllowed;
  if (error.status === 404) return exits.notFound;
  if (error.status === 409) return exits.conflict;
  return error.status === 0 || error.status === 429 || error.status >= 500 ? exits.unavailable : exits.failed;
}

/** With `--json`, one JSON value goes to standard output and nothing else does. Problems go to standard error. */
export class Output {
  constructor(
    readonly json: boolean,
    readonly color: boolean,
  ) {}
  #paint = (code: number, text: string) => (this.color ? `\u001b[${code}m${text}\u001b[0m` : text);
  bold = (text: string) => this.#paint(1, text);
  dim = (text: string) => this.#paint(2, text);
  /** `data` for programs, `text` for people. */
  print(data: unknown, text: string | (() => string)) {
    if (this.json) put("stdout", `${JSON.stringify(data, null, 2)}\n`);
    else {
      const lines = typeof text === "string" ? text : text();
      if (lines) put("stdout", lines.endsWith("\n") ? lines : `${lines}\n`);
    }
  }
  /** Something worth knowing that is not the answer. */
  note(text: string) {
    put("stderr", `${this.json ? JSON.stringify({ note: text }) : text}\n`);
  }
  problem(error: unknown) {
    const known = error instanceof Stop || error instanceof ApiError;
    const { code, message } = known
      ? (error as Stop | ApiError)
      : { code: "failed", message: error instanceof Error ? error.message : String(error) };
    const details =
      error instanceof ApiError ? { ...error.details, ...(error.requestId && { requestId: error.requestId }) } : {};
    const hint =
      error instanceof Stop
        ? error.hint
        : error instanceof ApiError && error.status === 401
          ? "Run `hirz login`."
          : undefined;
    if (this.json)
      return void put("stderr", `${JSON.stringify({ error: { code, message, ...(hint && { hint }), details } })}\n`);
    put("stderr", `${this.#paint(31, "error")} ${message}\n`);
    for (const { field, problem } of (details as { problems?: { field: string; problem: string }[] }).problems ?? [])
      put("stderr", `  ${field}: ${problem}\n`);
    if (hint) put("stderr", `${hint}\n`);
  }
  table(rows: string[][], titles: string[]): string {
    if (!rows.length) return this.dim("Nothing here.");
    // Other people wrote these. A terminal must not read them as commands of its own.
    rows = rows.map((row) => row.map((cell) => cell.replace(/\p{Cc}/gu, " ")));
    const widths = titles.map((title, i) => Math.max(title.length, ...rows.map((row) => (row[i] ?? "").length)));
    const line = (cells: string[]) =>
      cells
        .map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i]!)))
        .join("  ")
        .trimEnd();
    return [this.dim(line(titles)), ...rows.map(line)].join("\n");
  }
}

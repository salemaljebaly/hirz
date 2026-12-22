import type { ConnectionKind, SyncKind } from "@hirz/contracts";
import type { Route } from "../clouds";

/**
 * A small server that behaves as the documentation of a service says. It
 * proves our side of the conversation. Only a real account proves the rest.
 */
export type StandIn = {
  connection: [ConnectionKind, Record<string, unknown>];
  target: Record<string, unknown>;
  routes: Record<string, Route>;
  there: Shelf;
  /** Told apart by the method, unless the service sends everything as POST. */
  isWrite?: (request: Request, body: string) => boolean;
  /** Names as this service has them. */
  names?: [first: string, second: string, renamed: string];
};
export type StandIns = Partial<Record<SyncKind, () => StandIn | Promise<StandIn>>>;

type Row = { value: string; at: string; id: string; revision: number };
/** What the service holds. Every change moves its clock, as time does between two real ones. */
export class Shelf {
  rows = new Map<string, Row>();
  #clock = Date.parse("2026-01-01T00:00:00Z");
  #count = 0;
  constructor(first: Record<string, string> = { SOMEBODY_ELSES: "theirs" }) {
    for (const [key, value] of Object.entries(first)) this.set(key, value);
  }
  set(key: string, value: string) {
    this.#clock += 1000;
    this.#count += 1;
    const id = this.rows.get(key)?.id ?? `id-${this.#count}`;
    this.rows.set(key, { value, at: new Date(this.#clock).toISOString(), id, revision: this.#count });
    return this.rows.get(key)!;
  }
  delete(key: string) {
    return this.rows.delete(key);
  }
  byId(id: string) {
    return [...this.rows].find(([, row]) => row.id === id)?.[0];
  }
  /** Takes over a whole set, the way services do that have one request for everything. */
  replace(all: Record<string, string>) {
    for (const key of [...this.rows.keys()]) if (!(key in all)) this.rows.delete(key);
    for (const [key, value] of Object.entries(all)) if (this.rows.get(key)?.value !== value) this.set(key, value);
  }
  get list() {
    return [...this.rows].map(([key, row]) => ({ key, ...row }));
  }
  get values() {
    return Object.fromEntries([...this.rows].map(([key, { value }]) => [key, value]));
  }
}

type Given = { params: Record<string, string>; query: URLSearchParams; body: any; request: Request; text: string };
type Answer = Response | object | undefined | null | string;
/** `"GET /things/{id}"` to what it answers. Nothing is 204, and a number is a refusal with that status. */
export function answers(
  table: Record<string, (given: Given) => Answer | number | Promise<Answer | number>>,
  options: { allowed?: (request: Request, text: string) => boolean } = {},
): Route {
  const list = Object.entries(table).map(([name, run]) => {
    const [method, path = ""] = name.split(" ");
    const pattern = new RegExp(
      `^${path
        .split(/\{(\w+)\}/)
        .map((part, i) => (i % 2 ? `(?<${part}>[^/]+)` : part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")))
        .join("")}$`,
    );
    return { method, pattern, run };
  });
  return async (request) => {
    const url = new URL(request.url);
    const text = await request.text();
    if (options.allowed && !options.allowed(request, text)) return Response.json({ message: "no" }, { status: 401 });
    for (const { method, pattern, run } of list) {
      const found = method === request.method && pattern.exec(url.pathname);
      if (!found) continue;
      const params = Object.fromEntries(
        Object.entries(found.groups ?? {}).map(([name, value]) => [name, decodeURIComponent(value)]),
      );
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {}
      const answer = await run({ params, query: url.searchParams, body, request, text });
      if (answer === undefined || answer === null) return new Response(null, { status: 204 });
      if (typeof answer === "number") return Response.json({ message: "refused" }, { status: answer });
      return answer instanceof Response
        ? answer
        : typeof answer === "string"
          ? new Response(answer)
          : Response.json(answer);
    }
    if (request.method !== "GET") console.error("The stand-in does not know", request.method, url.pathname);
    return Response.json({ message: "not found" }, { status: 404 });
  };
}
export const withToken = (token: string, header = "authorization", before = "Bearer ") => ({
  allowed: (request: Request) => request.headers.get(header) === before + token,
});

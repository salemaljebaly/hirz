import { cover, covered } from "@hirz/contracts";

type Type = Parameters<typeof cover>[0];

/**
 * Every secret value that any test sends or receives is remembered here, and
 * every test server is searched for them when it stops: its logs, its metrics
 * and the traces it sent. So each test is also a test that nothing leaks.
 */
const canaries = new Set<string>();

export function keep<T>(type: Type, value: T): T {
  const walk = (open: unknown, closed: unknown) => {
    if (closed === covered && typeof open === "string") {
      if (open.length >= 8 && open !== covered) canaries.add(open);
    } else if (open && closed && typeof open === "object")
      for (const [name, item] of Object.entries(open)) walk(item, (closed as Record<string, unknown>)[name]);
  };
  walk(value, cover(type, value));
  return value;
}
export const plant = (value: string) => {
  canaries.add(value);
  return value;
};

/** Pieces of a value, as they are and in every disguise that somebody might give them. */
export const tracesOf = (value: string) =>
  [value.slice(0, 24), value.slice(-24), value.slice(12, 36)].flatMap((part) => [
    part,
    encodeURIComponent(part),
    Buffer.from(part).toString("hex"),
    ...[0, 1, 2].map((before) =>
      Buffer.from("x".repeat(before) + part)
        .toString("base64")
        .slice(before ? 4 : 0, -4),
    ),
    [...part].reverse().join(""),
  ]);

export function spill(texts: string[]) {
  const all = texts.join("\n");
  for (const value of canaries) {
    const forms = [
      value,
      JSON.stringify(value).slice(1, -1),
      encodeURIComponent(value),
      Buffer.from(value).toString("base64"),
    ];
    const at = forms.map((form) => all.indexOf(form)).find((place) => place >= 0);
    if (at !== undefined)
      throw new Error(`A secret value left the server: …${all.slice(Math.max(0, at - 200), at)}[here]`);
  }
}

let held: { url: string; bodies: string[] } | undefined;
/** An OpenTelemetry collector for all servers of this test process. */
export function collector() {
  if (held) return held;
  const bodies: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      return Response.json({});
    },
  });
  server.unref();
  held = { url: server.url.origin, bodies };
  return held;
}

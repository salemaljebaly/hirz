import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/** Only these leave the process: names we chose, numbers and outcomes. Never a path as it was called, never input. */
export type Attributes = Record<string, string | number>;
type Span = { trace: string; id: string };
type Ended = Span & {
  parent?: string | undefined;
  name: string;
  kind: number;
  from: number;
  to: number;
  failed: boolean;
  attributes: Attributes;
};
type Line = { at: number; level: string; message: string; fields: Attributes } & Partial<Span>;

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nano = (ms: number) => String(BigInt(Math.round(ms * 1000)) * 1000n);
const listed = (attributes: Attributes) =>
  Object.entries(attributes).map(([key, value]) => ({
    key,
    value: typeof value === "number" ? { doubleValue: value } : { stringValue: value },
  }));
const steps = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const most = 5_000;

/** Traces and error lines to any OpenTelemetry collector, and numbers for Prometheus. */
export class Telemetry {
  readonly #current = new AsyncLocalStorage<Span>();
  readonly #times = new Map<string, { name: string; labels: string; counts: number[]; sum: number; count: number }>();
  #spans: Ended[] = [];
  #lines: Line[] = [];
  readonly #timer?: ReturnType<typeof setInterval>;
  constructor(
    readonly endpoint: string | undefined,
    readonly service: string,
    readonly headers: Record<string, string> = {},
  ) {
    if (endpoint) this.#timer = setInterval(() => void this.flush(), 5_000);
    this.#timer?.unref();
  }

  /** What is running now, so that a log line can be found from its trace. */
  current = () => this.#current.getStore();

  /** Runs work as one span inside the span around it, and measures how long it takes. */
  async span<T>(
    name: string,
    work: (add: (more: Attributes) => void) => Promise<T>,
    options: { metric: string; labels?: Attributes; attributes?: Attributes; parent?: string | null; server?: boolean },
  ): Promise<T> {
    const [, given, above] = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(options.parent ?? "") ?? [];
    const around = this.current();
    const span: Span = { trace: around?.trace ?? given ?? hex(16), id: hex(8) };
    const from = performance.timeOrigin + performance.now();
    const labels = { ...options.labels };
    let failed = false;
    try {
      return await this.#current.run(span, () => work((more) => Object.assign(labels, more)));
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const to = performance.timeOrigin + performance.now();
      this.#measure(
        options.metric,
        { ...labels, outcome: failed || Number(labels.status) >= 500 ? "failed" : "ok" },
        (to - from) / 1000,
      );
      if (this.endpoint && this.#spans.length < most)
        this.#spans.push({
          ...span,
          parent: around?.id ?? above,
          name: labels.route ? `${labels.method} ${labels.route}` : name,
          kind: options.server ? 2 : 1,
          from,
          to,
          failed: failed || Number(labels.status) >= 500,
          attributes: { ...options.attributes, ...labels },
        });
    }
  }
  /** A line that was already cleaned by the log. */
  line(level: string, message: string, fields: Attributes) {
    if (this.endpoint && this.#lines.length < most)
      this.#lines.push({ at: Date.now(), level, message, fields, ...this.current() });
  }

  #measure(name: string, attributes: Attributes, seconds: number) {
    const labels = Object.entries(attributes)
      .map(([key, value]) => `${key}="${String(value).replace(/["\\\n]/g, "_")}"`)
      .join(",");
    const id = `${name}{${labels}}`;
    let held = this.#times.get(id);
    if (!held) {
      held = { name, labels, counts: steps.map(() => 0), sum: 0, count: 0 };
      this.#times.set(id, held);
    }
    const { counts } = held;
    steps.forEach((step, i) => {
      if (seconds <= step) counts[i]!++;
    });
    held.sum += seconds;
    held.count++;
  }

  /** The Prometheus text format. */
  metrics(gauges: { name: string; labels: string; value: number }[] = []) {
    const lines: string[] = [];
    const all = [...this.#times.values()].sort((a, b) => a.name.localeCompare(b.name));
    let last = "";
    for (const { name, labels, counts, sum, count } of all) {
      if (name !== last) lines.push(`# TYPE ${name} histogram`);
      last = name;
      steps.forEach((step, i) => void lines.push(`${name}_bucket{${labels},le="${step}"} ${counts[i]}`));
      lines.push(
        `${name}_bucket{${labels},le="+Inf"} ${count}`,
        `${name}_sum{${labels}} ${sum}`,
        `${name}_count{${labels}} ${count}`,
      );
    }
    for (const { name, labels, value } of gauges) {
      if (name !== last) lines.push(`# TYPE ${name} gauge`);
      last = name;
      lines.push(`${name}${labels && `{${labels}}`} ${value}`);
    }
    return `${lines.join("\n")}\n`;
  }

  /** What cannot be delivered is dropped: watching the product must never slow it down or fill its memory. */
  async flush() {
    if (!this.endpoint) return;
    const [spans, lines] = [this.#spans, this.#lines];
    this.#spans = [];
    this.#lines = [];
    const resource = { attributes: listed({ "service.name": this.service }) };
    const scope = { name: "hirz" };
    const numbers: Record<string, number> = { debug: 5, info: 9, warn: 13, error: 17 };
    await Promise.all([
      spans.length &&
        this.#send("traces", {
          resourceSpans: [
            {
              resource,
              scopeSpans: [
                {
                  scope,
                  spans: spans.map((span) => ({
                    traceId: span.trace,
                    spanId: span.id,
                    ...(span.parent && { parentSpanId: span.parent }),
                    name: span.name,
                    kind: span.kind,
                    startTimeUnixNano: nano(span.from),
                    endTimeUnixNano: nano(span.to),
                    attributes: listed(span.attributes),
                    status: { code: span.failed ? 2 : 0 },
                  })),
                },
              ],
            },
          ],
        }),
      lines.length &&
        this.#send("logs", {
          resourceLogs: [
            {
              resource,
              scopeLogs: [
                {
                  scope,
                  logRecords: lines.map(({ at, level, message, fields, trace, id }) => ({
                    timeUnixNano: nano(at),
                    severityText: level,
                    severityNumber: numbers[level],
                    body: { stringValue: message },
                    attributes: listed(fields),
                    ...(trace && { traceId: trace, spanId: id }),
                  })),
                },
              ],
            },
          ],
        }),
    ]);
  }
  async #send(kind: string, body: object) {
    await fetch(`${this.endpoint!.replace(/\/$/, "")}/v1/${kind}`, {
      method: "POST",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {});
  }
  async stop() {
    clearInterval(this.#timer);
    await this.flush();
  }
}

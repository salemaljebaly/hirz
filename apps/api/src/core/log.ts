import type { Settings } from "@hirz/config";
import type { Telemetry } from "./telemetry";

const levels = { debug: 0, info: 1, warn: 2, error: 3 };
/** Names that never belong in a log line, wherever they appear. */
const hidden = /pass|secret|token|value|authori[sz]ation|cookie|credential|private|sealed|key$/i;

export function redact(input: unknown, depth = 0): unknown {
  if (input instanceof Error) {
    // `detail` of a database error repeats the row, so only the code and the sentence are kept.
    const { code, constraint } = input as { code?: unknown; constraint?: unknown };
    return {
      name: input.name,
      message: withoutTokens(input.message).slice(0, 2000),
      stack: withoutTokens(input.stack ?? "")
        .split("\n")
        .slice(1, 12)
        .join("\n"),
      ...(code !== undefined && { code }),
      ...(constraint !== undefined && { constraint }),
      ...(input.cause !== undefined && depth < 3 && { cause: redact(input.cause, depth + 1) }),
    };
  }
  if (typeof input === "string") return withoutTokens(input);
  if (Buffer.isBuffer(input)) return "[bytes]";
  if (Array.isArray(input)) return depth > 4 ? "[…]" : input.slice(0, 20).map((item) => redact(item, depth + 1));
  if (input && typeof input === "object") {
    if (depth > 4) return "{…}";
    return Object.fromEntries(
      Object.entries(input).map(([name, item]) => [name, hidden.test(name) ? "[hidden]" : redact(item, depth + 1)]),
    );
  }
  return input;
}
/** Our own tokens are recognisable; a database error may repeat the parameters it was given. */
const withoutTokens = (text: string) =>
  text.replace(/\bhz[a-z]?_[\w-]{10,}/g, "[token]").replace(/\bparams:[\s\S]*?(?=\n\s+at |$)/g, "params: [hidden]");

export type Log = ReturnType<typeof makeLog>;
export function makeLog(
  level: Settings["LOG_LEVEL"],
  write: (line: string) => void = (line) => console.log(line),
  telemetry?: Telemetry,
) {
  const at =
    (name: keyof typeof levels) =>
    (message: string, fields: Record<string, unknown> = {}) => {
      if (levels[name] < levels[level]) return;
      const [text, clean] = [withoutTokens(message), redact(fields) as object];
      const trace = telemetry?.current()?.trace;
      write(
        JSON.stringify({
          time: new Date().toISOString(),
          level: name,
          message: text,
          ...clean,
          ...(trace && { trace }),
        }),
      );
      if (levels[name] >= levels.warn)
        telemetry?.line(
          name,
          text,
          Object.fromEntries(
            Object.entries(clean).map(([key, value]) => [
              key,
              typeof value === "object" ? JSON.stringify(value) : value,
            ]),
          ),
        );
    };
  return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
}

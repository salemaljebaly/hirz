import { Transform } from "node:stream";

export type Call = { id?: unknown; method: string; tool: string | null };
type Message = { id?: unknown; method?: unknown; params?: { name?: unknown }; result?: { tools?: unknown } };

const known = new Set(["jsonrpc", "id", "method", "params", "result", "error"]);
/**
 * What an agent asks an MCP server for, and the same text written anew. A
 * server may read a name that comes twice, or in capitals, in another way
 * than we do. Undefined when it cannot be read.
 */
export function readCalls(body: string): { calls: Call[]; body: string } | undefined {
  if (!body.trim()) return { calls: [], body };
  try {
    const read = JSON.parse(body) as Message | Message[];
    const all = Array.isArray(read) ? read : [read];
    const clear = all.every(
      (one) =>
        Object.keys(one).every((key) => known.has(key)) &&
        Object.keys(one.params ?? {}).every((key) => key === "name" || key.toLowerCase() !== "name"),
    );
    if (!clear) return;
    const calls = all
      .filter((one) => typeof one.method === "string")
      .map(({ id, method, params }) => ({
        id,
        method: method as string,
        tool: method === "tools/call" ? (typeof params?.name === "string" ? params.name : "") : null,
      }));
    return { calls, body: JSON.stringify(read) };
  } catch {
    return;
  }
}
export const toolsOf = (calls: Call[]) => calls.filter(({ method }) => method === "tools/call").map(({ tool }) => tool);

/** An answer that the agent can read, in the server's place. */
export function answerFor(calls: Call[], text: string): string {
  const answers = calls
    .filter(({ id }) => id !== undefined)
    .map(({ id, method }) =>
      method === "tools/call"
        ? { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } }
        : { jsonrpc: "2.0", id, error: { code: -32600, message: text } },
    );
  return JSON.stringify(answers.length === 1 ? answers[0] : answers);
}

const narrowed = (text: string, tools: string[]) => {
  const only = (message: Message) => {
    const list = message?.result?.tools;
    if (!Array.isArray(list)) return message;
    return {
      ...message,
      result: { ...message.result, tools: list.filter((tool) => tools.includes((tool as { name: string })?.name)) },
    };
  };
  try {
    const read = JSON.parse(text) as Message | Message[];
    return JSON.stringify(Array.isArray(read) ? read.map(only) : only(read));
  } catch {
    return text;
  }
};
/** Leaves out the tools that the agent may not use, from an answer or from a stream of events. */
export function onlyTools(tools: string[], events: boolean): Transform {
  let held = "";
  return new Transform({
    transform(part, _, next) {
      held += Buffer.from(part).toString("latin1");
      if (!events) return next();
      const lines = held.split("\n");
      held = lines.pop()!;
      const out = lines.map((line) => {
        if (!line.startsWith("data:")) return line;
        const text = Buffer.from(line.slice(5).trim(), "latin1").toString();
        return `data: ${Buffer.from(narrowed(text, tools)).toString("latin1")}`;
      });
      next(null, lines.length ? Buffer.from(`${out.join("\n")}\n`, "latin1") : undefined);
    },
    flush(done) {
      done(null, events ? Buffer.from(held, "latin1") : narrowed(Buffer.from(held, "latin1").toString(), tools));
    },
  });
}

import type { IncomingMessage, ServerResponse } from "node:http";
import { ApiError, type BodyInput, type contract } from "@hirz/contracts";
import type { Authority } from "./authority";
import type { Source } from "./proxy";
import { bundleOf, mcpConfig, surroundings } from "./surroundings";

/** Programs that know nothing of proxies send the token where their own credential would be. */
export const tokenAmong = (request: IncomingMessage) =>
  /hzn_[A-Za-z0-9_-]+/.exec([request.url, ...request.rawHeaders].join("\n"))?.[0];

/** For a machine that has nothing but a shell. */
const script = (origin: string, values: Record<string, string>, mcp: string) => {
  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const lines = Object.entries(values)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${quoted(value)}`);
  return [
    "mkdir -p /tmp/hirz-agent",
    ...["ca", "bundle"].map(
      (file) => `curl -fsS --noproxy '*' -o /tmp/hirz-agent/${file}.pem ${quoted(`${origin}/${file}.pem`)}`,
    ),
    `printf %s ${quoted(mcp)} > /tmp/hirz-agent/mcp.json`,
    ...lines,
    "",
  ].join("\n");
};

/** What the proxy says itself: who it is, and what an agent needs to begin, to hand on and to finish. */
export async function desk(request: IncomingMessage, answer: ServerResponse, source: Source, authority: Authority) {
  const [path] = request.url!.split("?");
  const say = (status: number, body: string, type = "text/plain") =>
    void answer.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);
  const json = (value: unknown) => say(200, JSON.stringify(value), "application/json");
  const pem = "application/x-pem-file";
  if (path === "/health") return say(200, "ok");
  if (path === "/ca.pem") return say(200, authority.certificate, pem);
  if (path === "/bundle.pem") return say(200, bundleOf(authority.certificate), pem);
  const doing = `${request.method} ${path}`;
  if (!["GET /setup", "GET /setup.sh", "POST /child", "POST /leave"].includes(doing))
    return say(404, "This is a proxy for agents. Its certificate is at /ca.pem.\n");
  const token = tokenAmong(request);
  if (!token) return say(401, "Send the token of the session.\n");
  try {
    if (path === "/leave") return json(await source.leave(token));
    if (path === "/child") {
      const parts: Buffer[] = [];
      for await (const part of request) if (parts.push(part) > 100) throw new SyntaxError();
      const wanted = JSON.parse(Buffer.concat(parts).toString() || "{}") as Omit<
        BodyInput<typeof contract.broker.child>,
        "token"
      >;
      return json(await source.child(token, wanted));
    }
    const setUp = await source.setUp(token);
    if (path === "/setup") return json(setUp);
    const origin = `http://${request.headers.host}`;
    const [certificate, bundle, mcp] = ["ca.pem", "bundle.pem", "mcp.json"].map(
      (file) => `/tmp/hirz-agent/${file}`,
    ) as [string, string, string];
    const to = { proxy: origin, token };
    const values = surroundings(setUp, { ...to, doors: [], certificate, bundle, mcp });
    say(200, script(origin, values, mcpConfig(setUp, to)), "text/x-shellscript");
  } catch (error) {
    if (error instanceof SyntaxError) return say(400, "Send JSON.\n");
    if (!(error instanceof ApiError)) throw error;
    const { code, message, details } = error;
    say(error.status || 503, JSON.stringify({ error: { code, message, details } }), "application/json");
  }
}

import {
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request as plainRequest,
  type RequestOptions,
  type ServerResponse,
} from "node:http";
import { request as tlsRequest } from "node:https";
import { isIP } from "node:net";
import { type Duplex, pipeline, type Readable } from "node:stream";
import { type ConnectionOptions, checkServerIdentity } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from "node:zlib";
import type { OpenService } from "@hirz/contracts";
import { AwsV4Signer } from "aws4fetch";
import { covering, coverText } from "./cover";
import { type Asked, isAbout, isOdd, isUnnamed, letThrough, pathFits, servicesAt } from "./match";
import { answerFor, type Call, onlyTools, readCalls, toolsOf } from "./mcp";
import { approved, askHook, No, type Outcome } from "./permit";
import type { Live, Work } from "./proxy";
import { type Watch, witness } from "./watch";
import { trusted } from "./wire";

/** Bodies that have to be looked at are kept in memory, so there is an end to them. */
const most = 10 * 1024 * 1024;
const ofConnection =
  /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|expect|host|content-length)$/i;
const other = /^x-(http-)?method(-override)?$/i;

export type Place = { host: string; port: number; tls: boolean };

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > most)
      throw new No(413, "too_large", "This service looks at bodies, and one over 10 MB cannot be looked at.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
const isText = (body: Buffer) => {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
    return true;
  } catch {
    return false;
  }
};
/** Pairs, as they came. Names that come twice stay two. */
const pairsOf = (raw: string[]) =>
  Array.from({ length: raw.length / 2 }, (_, i) => [raw[2 * i]!, raw[2 * i + 1]!] as [string, string]);

const holds = (value: string, token: string) => {
  const [, basic] = /^basic (.+)$/i.exec(value) ?? [];
  return value.includes(token) || (!!basic && Buffer.from(basic, "base64").toString().includes(token));
};

type Wanted = {
  method: string;
  path: string;
  query: string;
  headers: [string, string][];
  body: Buffer | undefined;
};
/** One request, on its way through the rules of its service. */
export async function pass(
  proxy: Work,
  live: Live,
  at: Place,
  request: IncomingMessage,
  answer: ServerResponse | Duplex,
): Promise<void> {
  const began = Date.now();
  const upgrade = !("writeHead" in answer);
  const [path = "/", ...rest] = (request.url ?? "/").split("?");
  const wanted: Wanted = {
    method: request.method ?? "GET",
    path,
    query: rest.length ? `?${rest.join("?").replaceAll(live.token, "")}` : "",
    // What opens this proxy is nobody else's business.
    headers: pairsOf(request.rawHeaders).filter(
      ([name, value]) => !ofConnection.test(name) && !holds(value, live.token),
    ),
    body: undefined,
  };
  let service: OpenService | undefined;
  let asked: Asked = { method: wanted.method, path, tools: [] };
  let calls: Call[] | undefined;
  const log = (outcome: Outcome, status: number | null, reason: string | null = null) =>
    proxy.log(live, {
      service: service?.name ?? null,
      method: wanted.method,
      target: `${at.host}${at.port === (at.tls ? 443 : 80) ? "" : `:${at.port}`}${path}`.slice(0, 2000),
      tool: asked.tools.length ? asked.tools.join(", ").slice(0, 200) : null,
      status,
      outcome,
      reason,
      ms: Date.now() - began,
    });
  const refuse = (error: No) => {
    log(error.outcome, null, error.message);
    // An agent reads the answer of a tool. It does not always read an error of HTTP.
    const inMcp = service?.kind === "mcp" && calls?.some(({ id }) => id !== undefined);
    const body = inMcp
      ? answerFor(calls!, error.message)
      : JSON.stringify({
          ...{ error: error.code, message: error.message, service: service?.name ?? null },
          ...proxy.options.watch?.says?.(error.status, error.message),
        });
    const headers: OutgoingHttpHeaders = {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      "x-hirz-proxy": error.code,
      ...(error.retry && { "retry-after": String(error.retry) }),
      connection: "close",
    };
    if (!upgrade) return void (answer as ServerResponse).writeHead(inMcp ? 200 : error.status, headers).end(body);
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    answer.end(`HTTP/1.1 ${error.status} Refused\r\n${lines.join("\r\n")}\r\n\r\n${body}`);
  };
  let watch: Watch | undefined;
  try {
    const { watch: book } = proxy.options;
    if (book) {
      if (book.reads && !upgrade) wanted.body = await bodyOf(request);
      const begun = await book.begin({ method: wanted.method, url: described(at, wanted), body: wanted.body });
      watch = begun;
      const no = begun.judge(begun.command);
      if (no) throw new No(403, "command_refused", no);
      const local = upgrade
        ? undefined
        : await book.answer?.(at, path, async () => wanted.body ?? (await bodyOf(request)));
      if (local) return void (answer as ServerResponse).writeHead(local.status, local.headers).end(local.body);
    }
    const all = servicesAt(live.session, at);
    service = all.find(({ kind, http }) => kind !== "mcp" || pathFits(http!.paths, path)) ?? all[0];
    if (!service) {
      if (!letThrough(live.session, at))
        throw new No(403, "not_in_bundle", `This agent may not reach ${at.host}. No service of its bundle covers it.`);
      return await send(proxy, live, at, wanted, request, answer, undefined, log, request, undefined, watch);
    }
    const rules = service.http!;
    if (service.problem)
      throw new No(503, "service_unusable", `${service.name} cannot be used: ${service.problem}`, "failed");
    if (
      ["TRACE", "CONNECT"].includes(wanted.method) ||
      (rules.methods.length && !rules.methods.includes(wanted.method))
    )
      throw new No(403, "method_refused", `${service.name} does not allow ${wanted.method} for this agent.`);
    const narrow = [rules.paths, service.ask?.paths, service.hook?.paths].some((paths) => paths?.length);
    if (narrow && isOdd(path))
      throw new No(400, "path_unclear", "This path can be read in more than one way. Write it without %2F, .. and //.");
    if (!pathFits(rules.paths, path))
      throw new No(403, "path_refused", `${service.name} does not allow ${path} for this agent.`);
    // Some servers take the method from a header, and then the rule above was about another one.
    if (rules.methods.length || service.ask || service.hook)
      wanted.headers = wanted.headers.filter(([name]) => !other.test(name));

    const looks =
      service.kind === "mcp" ||
      service.ask ||
      service.hook ||
      rules.replace.some((one) => one.in.includes("body")) ||
      (rules.aws && !signs(wanted.headers));
    // Behind a web socket the tools would be out of sight, and so nobody could refuse one.
    if (upgrade && service.kind === "mcp")
      throw new No(400, "body_unclear", "An MCP server is spoken to with requests here, and not through a web socket.");
    if (looks && !upgrade) wanted.body ??= await bodyOf(request);
    if (service.kind === "mcp") {
      const read = readCalls(wanted.body?.toString() ?? "");
      if (!read) throw new No(400, "body_unclear", "This is no message of MCP that can be read.");
      calls = read.calls;
      wanted.body = Buffer.from(read.body);
      asked = { ...asked, tools: toolsOf(calls) };
      const no = asked.tools.find((tool) => rules.tools.length && !rules.tools.includes(tool ?? ""));
      if (no !== undefined)
        throw new No(
          403,
          "tool_refused",
          `The tool ${no || "without a name"} of ${service.name} is not for this agent.`,
        );
    }
    if (service.hook && isAbout(service.hook, asked))
      await askHook(live, service, {
        request: { ...shown(wanted), host: at.host, port: at.port, path: wanted.path, query: wanted.query.slice(1) },
        tools: asked.tools,
      });
    // At an MCP server the tools do something. The rest only finds out what there is.
    const acts = service.kind !== "mcp" || asked.tools.length > 0;
    if (service.ask && acts && isAbout(service.ask, asked)) await askPerson(proxy, live, service, at, wanted, asked);
    const ready = await withCredential(service, at, wanted);
    await send(proxy, live, at, ready, request, answer, service, log, wanted.body ? undefined : request, calls, watch);
  } catch (error) {
    if (error instanceof No) return refuse(error);
    if (live.ended) return void answer.destroy();
    watch?.track("error", (error as Error).message);
    proxy.options.log(`${at.host}: ${(error as Error).message}`, true);
    refuse(new No(502, "unreachable", `${at.host} cannot be reached: ${(error as Error).message}`, "failed"));
  }
}

const described = (at: Place, { path, query }: Wanted) => {
  const usual = at.port === (at.tls ? 443 : 80);
  return `${at.tls ? "https" : "http"}://${at.host}${usual ? "" : `:${at.port}`}${path}${query}`;
};
const shown = ({ method, headers, body = Buffer.alloc(0) }: Wanted) => {
  const bodyIsText = isText(body);
  return { method, headers, body: body.toString(bodyIsText ? "utf8" : "base64"), bodyIsText };
};
async function askPerson(proxy: Work, live: Live, service: OpenService, at: Place, wanted: Wanted, asked: Asked) {
  if ((wanted.body?.length ?? 0) > 200_000)
    throw new No(413, "too_large", "A person has to approve this, and nobody can read more than 200 KB.");
  const target = `${at.host}${wanted.path}`;
  const { headers, ...rest } = shown(wanted);
  await approved(proxy, live, {
    service: service.id,
    title: asked.tools.length ? `${asked.tools.join(", ")} · ${target}` : `${wanted.method} ${target}`,
    request: {
      ...rest,
      url: described(at, wanted),
      headers: headers.filter(([name]) => !/^(authorization|cookie)$/i.test(name)),
    },
  });
}

/** The hash of the body came along, or the service does not ask for one. */
const signs = (headers: [string, string][]) =>
  headers.some(([name]) => /^x-amz-content-sha256$/i.test(name)) ||
  headers.some(([name, value]) => /^authorization$/i.test(name) && value.includes("/s3/aws4_request"));

async function withCredential(service: OpenService, at: Place, wanted: Wanted): Promise<Wanted> {
  const { headers, replace, aws } = service.http!;
  const next: Wanted = { ...wanted, headers: [...wanted.headers] };
  for (const { text, value, in: places } of replace) {
    const encoded = encodeURIComponent(value);
    if (places.includes("path"))
      next.path = next.path.replaceAll(encodeURIComponent(text), encoded).replaceAll(text, encoded);
    if (places.includes("query"))
      next.query = next.query.replaceAll(encodeURIComponent(text), encoded).replaceAll(text, encoded);
    if (places.includes("headers"))
      next.headers = next.headers.map(([name, held]) => {
        const basic = /^basic (.+)$/i.exec(held);
        if (!basic) return [name, held.replaceAll(text, value)];
        const inside = Buffer.from(basic[1]!, "base64").toString();
        return [name, `Basic ${Buffer.from(inside.replaceAll(text, value)).toString("base64")}`];
      });
    if (
      places.includes("body") &&
      next.body?.length &&
      !next.headers.some(([name]) => /^content-encoding$/i.test(name))
    )
      next.body = Buffer.from(
        next.body.toString("latin1").replaceAll(text, Buffer.from(value).toString("latin1")),
        "latin1",
      );
  }
  const own = new Set(headers.map(({ name }) => name.toLowerCase()));
  // A credential of the agent does not go along with ours.
  if (own.size && own.has("authorization") === false && !replace.length) own.add("authorization");
  next.headers = next.headers.filter(([name]) => !own.has(name.toLowerCase()));
  next.headers.push(...headers.map(({ name, value }) => [name, value] as [string, string]));
  if (!aws) return next;

  const before = next.headers.find(([name]) => /^authorization$/i.test(name))?.[1] ?? "";
  const [, region, name] = /Credential=[^/]+\/\d+\/([^/]+)\/([^/]+)\/aws4_request/.exec(before) ?? [];
  const stream = next.headers.find(([name]) => /^x-amz-content-sha256$/i.test(name))?.[1] ?? "";
  if (stream.startsWith("STREAMING-AWS4"))
    throw new No(
      400,
      "cannot_sign",
      "Send this without signed chunks. Set AWS_REQUEST_CHECKSUM_CALCULATION=when_required.",
    );
  const kept = next.headers.filter(([name]) => !/^(authorization|x-amz-date|x-amz-security-token)$/i.test(name));
  const signer = new AwsV4Signer({
    url: described(at, next),
    method: next.method,
    headers: kept.filter(([name]) => /^(x-amz-|content-type$)/i.test(name)),
    accessKeyId: aws.keyId,
    secretAccessKey: aws.secretKey,
    ...(aws.sessionToken && { sessionToken: aws.sessionToken }),
    ...(region && { region }),
    ...(name && { service: name }),
    ...(next.body?.length && { body: new Uint8Array(next.body) }),
  });
  const { headers: signed } = await signer.sign();
  const names = new Set([...signed.keys()]);
  next.headers = [...kept.filter(([name]) => !names.has(name.toLowerCase())), ...signed.entries()];
  return next;
}

const unpackers: Record<string, () => Duplex> = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
  zstd: createZstdDecompress,
};
type Log = (outcome: Outcome, status: number | null, reason?: string | null) => void;

/** On to the real server, and back with everything covered that must not come back. */
async function send(
  proxy: Work,
  live: Live,
  at: Place,
  wanted: Wanted,
  request: IncomingMessage,
  answer: ServerResponse | Duplex,
  service: OpenService | undefined,
  log: Log,
  body: Readable | undefined = request,
  calls?: Call[],
  watch?: Watch,
): Promise<void> {
  const upgrade = !("writeHead" in answer);
  const hide = service?.hide ?? [];
  const real = await proxy.address(at, !service && isUnnamed(live.session, at));
  const headers: Record<string, string | string[]> = { Host: request.headers.host ?? at.host };
  const usual = at.port === (at.tls ? 443 : 80);
  // The place that was asked for counts, and not what the request calls it.
  headers.Host = usual ? at.host : `${at.host}:${at.port}`;
  for (const [name, value] of wanted.headers) {
    const same = Object.keys(headers).find((known) => known.toLowerCase() === name.toLowerCase()) ?? name;
    headers[same] = same in headers ? [headers[same]!, value].flat() : value;
  }
  if (hide.length) {
    // A value that comes back packed, or a few letters at a time, could not be covered. A signature does not send it.
    const without = service?.http?.aws
      ? /^(accept-encoding|sec-websocket-extensions)$/i
      : /^(accept-encoding|sec-websocket-extensions|range|if-range)$/i;
    for (const name of Object.keys(headers)) if (without.test(name)) delete headers[name];
    headers["Accept-Encoding"] = "identity";
  }
  const length = request.headers["content-length"];
  if (wanted.body) headers["Content-Length"] = String(wanted.body.length);
  else if (length !== undefined) headers["Content-Length"] = length;
  // Without a word about its length the other side could take a body for the next request.
  else if (request.headers["transfer-encoding"]) headers["Transfer-Encoding"] = "chunked";
  if (upgrade) Object.assign(headers, { Connection: "Upgrade", Upgrade: request.headers.upgrade ?? "websocket" });
  const options: ConnectionOptions & RequestOptions = {
    ...{ ...real, method: wanted.method, path: wanted.path + wanted.query, headers },
    ...(at.tls && {
      // A name, and never an address. Behind a gateway the connection goes to another one than the certificate is for.
      ...(isIP(at.host)
        ? { checkServerIdentity: (_, cert) => checkServerIdentity(at.host, cert) }
        : { servername: at.host }),
      ca: trusted(proxy, service?.http?.ca ?? null),
    }),
  };
  const out = (at.tls ? tlsRequest : plainRequest)(options);
  const cover = coverText(hide);
  await new Promise<void>((done, fail) => {
    const stop = () => {
      out.destroy();
      answer.destroy();
      done();
    };
    const free = live.hold(stop);
    const end = (error?: Error) => {
      free();
      error ? fail(error) : done();
    };
    out.once("error", (error) => (live.ended ? stop() : end(error)));
    answer.once("close", () => {
      out.destroy();
      free();
      done();
    });
    out.once("upgrade", (response, socket, head) => {
      log("allowed", response.statusCode ?? 101);
      const lines = pairsOf(response.rawHeaders).map(([name, value]) => `${name}: ${cover(value)}`);
      answer.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join("\r\n")}\r\n\r\n`);
      watch?.track("answer", String(response.statusCode));
      const back = covering(hide);
      if (head.length) back.write(head);
      const seen = (kind: "in" | "out") => (watch ? [witness(watch.track, kind)] : []);
      // The frames of a web socket have the same length after the stars.
      pipeline([socket, back, ...seen("out"), answer as Duplex], () => end());
      pipeline([answer as Duplex, ...seen("in"), socket], () => end());
    });
    out.once("response", (response) => {
      const status = response.statusCode ?? 502;
      log("allowed", status);
      watch?.track("answer", String(status));
      if (status === 401 && service) proxy.stale(live);
      const packed = String(response.headers["content-encoding"] ?? "").toLowerCase();
      const packs = hide.length || calls ? packed.split(/[\s,]+/).filter((name) => name && name !== "identity") : [];
      const unpack = packs.map((name) => unpackers[name]).reverse();
      if (packs.length && hide.length && unpack.includes(undefined) && packed !== "aws-chunked") {
        response.destroy();
        return end(new Error(`it answers in ${packed}, which cannot be read here.`));
      }
      const unpacks = unpack.filter((make) => make !== undefined);
      const events = String(response.headers["content-type"] ?? "").includes("text/event-stream");
      const narrows = !!service?.http?.tools.length && !!calls?.some(({ method }) => method === "tools/list");
      const pairs = pairsOf(response.rawHeaders)
        .filter(([name]) => !/^(connection|keep-alive|transfer-encoding|proxy-.*)$/i.test(name))
        .filter(
          ([name]) =>
            !(
              (unpacks.length && /^content-encoding$/i.test(name)) ||
              ((unpacks.length || narrows) && /^content-length$/i.test(name))
            ),
        )
        .map(([name, value]) => [cover(name), cover(value)]);
      const steps = [
        ...unpacks.map((make) => make()),
        ...(narrows ? [onlyTools(service!.http!.tools, events)] : []),
        ...(hide.length ? [covering(hide)] : []),
        ...(watch ? [witness(watch.track, "out")] : []),
      ];
      if (upgrade) {
        const lines = [...pairs, ["connection", "close"]].map(([name, value]) => `${name}: ${value}`);
        answer.write(`HTTP/1.1 ${status} ${cover(response.statusMessage ?? "")}\r\n${lines.join("\r\n")}\r\n\r\n`);
      } else {
        const to = answer as ServerResponse;
        const grouped: Record<string, string[]> = {};
        for (const [name, value] of pairs) grouped[name!] = [...(grouped[name!] ?? []), value!];
        to.writeHead(status, cover(response.statusMessage ?? ""), grouped);
        to.flushHeaders();
      }
      pipeline([response, ...steps, answer] as [Readable, ...Duplex[]], () => {
        answer.end();
        end();
      });
    });
    if (wanted.body) {
      // The credential may be in what goes there by now, so it is covered here too.
      watch?.track("in", cover(wanted.body.toString("latin1")));
      out.end(wanted.body);
    } else if (upgrade) out.end();
    else if (body && watch) body.pipe(witness(watch.track, "in")).pipe(out);
    else if (body) body.pipe(out);
    else out.end();
  });
}

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";
import type { Answer, BodyInput, contract, OpenService, OpenSession } from "@hirz/contracts";
import { allowed, type Lookup, readRule } from "@hirz/tunnel";
import type { Authority } from "./authority";
import { desk, tokenAmong } from "./desk";
import { type Place, pass } from "./http";
import { isUnnamed, letThrough, serviceNamed, servicesAt } from "./match";
import { talk } from "./talk";
import type { Requests } from "./watch";

type Broker = typeof contract.broker;
type Without<T> = T extends unknown ? Omit<T, "proof"> : never;
export type Question = Without<BodyInput<Broker["ask"]>>;
export type Entry = BodyInput<Broker["report"]>["requests"][number];
/** Whoever knows the sessions: the server, asked with the token of this proxy. */
export type Source = {
  open(token: string): Promise<OpenSession>;
  check(sessions: string[]): Promise<Answer<Broker["check"]>["sessions"]>;
  ask(question: Question): Promise<Answer<Broker["ask"]>>;
  report(requests: Entry[]): Promise<unknown>;
  hello(hello: { fingerprint: string }): Promise<unknown>;
  /** For agents, who may not be able to reach the server themselves. */
  setUp(token: string): Promise<Answer<Broker["setUp"]>>;
  child(token: string, wanted: Omit<BodyInput<Broker["child"]>, "token">): Promise<Answer<Broker["child"]>>;
  leave(token: string): Promise<Answer<Broker["leave"]>>;
  /** The server has said that this session, or this proxy, is over. Anything else is a failure that may pass. */
  isOver(error: unknown): boolean;
};
export type Options = {
  source: Source;
  authority: Authority;
  /** What it proves itself with where agents use SSH. */
  sshKey: string;
  /** Without one nobody can call it, and it gets its connections from `take`. */
  port?: number;
  hostname?: string;
  /** Where it may go. Without rules everywhere but its own machine and the places where clouds give out credentials. */
  rules?: ReturnType<typeof readRule>[];
  /** Places it may go to in any case, such as a database on this machine. */
  extra?: ReturnType<typeof readRule>[];
  /** Certificates of authorities that it trusts besides the public ones. */
  trust?: string[];
  /** Seconds that sessions go on while the server cannot be reached. */
  patience?: number;
  /** How names are looked up, for tests. */
  find?: Lookup;
  /** Another way to every place, such as through a gateway. The rules above do not count then. */
  reach?(host: string, port: number): Promise<{ host: string; port: number }>;
  /** Writes down everything that passes. */
  watch?: Requests;
  /** It is nothing but a door to this one service, for whoever comes with `take`. */
  only?: { token: string; service: string };
  log(text: string, problem?: boolean): void;
};
/** After so many seconds what a session may do is read again, so a changed secret is used. */
const fresh = 30;
const internet = readRule("internet");
export const inside = ".hirz.internal";

/** One session that agents use now, with everything that has to end when it ends. */
export class Live {
  ended = false;
  readAt = Date.now();
  usedAt = Date.now();
  reading: Promise<void> | undefined;
  readonly #stops = new Set<() => void>();
  constructor(
    readonly token: string,
    public session: OpenSession,
  ) {}
  /** Called when the session ends before the work does. */
  hold(stop: () => void): () => void {
    if (this.ended) stop();
    this.#stops.add(stop);
    return () => this.#stops.delete(stop);
  }
  get busy() {
    return this.#stops.size > 0;
  }
  end() {
    this.ended = true;
    for (const stop of [...this.#stops]) stop();
    this.#stops.clear();
  }
}
const keyOf = (token: string) => createHash("sha256").update(token).digest("hex");
const tokenIn = (text: string | undefined) => {
  const [, kind, rest = ""] = /^(\S+)\s+(.+)$/.exec(text ?? "") ?? [];
  if (/^bearer$/i.test(kind ?? "")) return rest;
  if (!/^basic$/i.test(kind ?? "")) return;
  const plain = Buffer.from(rest, "base64").toString();
  const [user = "", word = ""] = [plain.slice(0, plain.indexOf(":")), plain.slice(plain.indexOf(":") + 1)];
  return word || user;
};

/** The address of a service that agents reach under `/s/<its name>`. */
function placeOf({ http }: OpenService): Place | undefined {
  const pattern = http?.hosts.find((host) => !host.includes("*"));
  if (!pattern) return;
  const tls = !pattern.startsWith("http://");
  const [host = "", port] = pattern.replace("http://", "").split(":");
  return { host, port: Number(port ?? (tls ? 443 : 80)), tls };
}

/** What the parts that carry something need of the whole. */
export type Work = {
  options: Options;
  log(live: Live, entry: Omit<Entry, "session" | "at">): void;
  stale(live: Live): void;
  /** `unnamed` when nobody wrote this place down. Then it has to be on the internet, or whoever runs the proxy allows it. */
  address(place: { host: string; port: number }, unnamed?: boolean): Promise<{ host: string; port: number }>;
  decide(live: Live, question: Omit<Question, "token">): ReturnType<Source["ask"]>;
};
/**
 * Where the traffic of agents leaves. An agent has a token that opens only
 * this. The credentials are put in here, on the way out, and covered in
 * whatever comes back.
 */
export function startProxy(options: Options) {
  const { source, authority, patience = 60 } = options;
  const lives = new Map<string, Live>();
  const opening = new Map<string, Promise<Live>>();
  let entries: Entry[] = [];
  let reachedAt = Date.now();
  let stopped = false;

  const refresh = (live: Live): Promise<void> => {
    live.reading ??= source
      .open(live.token)
      .then((session) => {
        live.session = session;
        live.readAt = Date.now();
      })
      .catch((error) => {
        if (source.isOver(error)) finish(live);
        else if (Date.now() - live.readAt > (fresh + patience) * 1000) throw error;
      })
      .finally(() => {
        live.reading = undefined;
      });
    return live.reading;
  };
  const finish = (live: Live) => {
    lives.delete(keyOf(live.token));
    live.end();
  };
  /** The session of a token. It is asked for once, however many connections come at the same time. */
  async function enter(token: string): Promise<Live | undefined> {
    const key = keyOf(token);
    let live = lives.get(key);
    if (!live) {
      const asked =
        opening.get(key) ??
        source.open(token).then((session) => {
          reachedAt = Date.now();
          const made = new Live(token, session);
          lives.set(key, made);
          return made;
        });
      opening.set(key, asked);
      try {
        live = await asked;
      } catch (error) {
        if (source.isOver(error)) return;
        throw error;
      } finally {
        opening.delete(key);
      }
    } else if (Date.now() - live.readAt > fresh * 1000) await refresh(live);
    live.usedAt = Date.now();
    if (Date.parse(live.session.expiresAt) <= Date.now()) finish(live);
    return live.ended ? undefined : live;
  }

  /** Once a second: whoever was stopped is cut off, and whoever was changed is read again. */
  async function look() {
    const now = Date.now();
    for (const live of lives.values()) {
      if (Date.parse(live.session.expiresAt) <= now) finish(live);
      else if (!live.busy && now - live.usedAt > 120_000) lives.delete(keyOf(live.token));
    }
    const all = [...lives.values()];
    if (!all.length) return;
    try {
      const known = new Map((await source.check(all.map(({ session }) => session.id))).map((one) => [one.id, one]));
      reachedAt = Date.now();
      for (const live of all) {
        const now = known.get(live.session.id);
        if (!now) finish(live);
        else if (now.revision !== live.session.revision) await refresh(live).catch(() => {});
      }
    } catch (error) {
      // Without the server nobody could be stopped any more, so this does not go on for long.
      if (source.isOver(error) || Date.now() - reachedAt > patience * 1000) for (const live of all) finish(live);
    }
  }
  async function send() {
    const now = entries.splice(0, 1000);
    if (!now.length) return;
    try {
      await source.report(now);
    } catch {
      entries = [...now, ...entries].slice(-20_000);
    }
  }
  const every = (ms: number, work: () => Promise<unknown>) => {
    let timer: Timer;
    const round = async () => {
      await work().catch(() => {});
      if (!stopped) timer = setTimeout(round, ms);
    };
    timer = setTimeout(round, ms);
    return () => clearTimeout(timer);
  };
  const timers = [
    every(1000, look),
    every(1000, send),
    every(20_000, () => source.hello({ fingerprint: authority.fingerprint })),
  ];

  const self: Work = {
    options,
    log(live, entry) {
      entries.push({ ...entry, session: live.session.id, at: new Date().toISOString() });
    },
    /** The credential was refused over there. The next request reads it anew. */
    stale(live) {
      if (Date.now() - live.readAt > 2000) live.readAt = 0;
    },
    async address(place, unnamed) {
      const { rules = [], extra = [], find } = options;
      if (options.reach) return options.reach(place.host, place.port);
      const own = extra.length ? await allowed(extra, place, find).catch(() => undefined) : undefined;
      const { port } = place;
      if (own) return { host: own, port };
      const host = await allowed(unnamed && !rules.length ? [internet] : rules, place, find).catch((error) => {
        throw new Error(String(error.message).replace("The gateway", "The proxy"));
      });
      return { host, port };
    },
    async decide(live, question) {
      const until = Date.now() + 45_000;
      for (;;) {
        const said = await source.ask({ ...question, token: live.token, wait: 20 });
        if (said.state !== "open" || live.ended || Date.now() + 5000 > until) return said;
      }
    },
  };

  // What comes out of the tunnels. Which session and which place it is for, is remembered with the socket.
  const known = new WeakMap<object, { live: Live; at: Place }>();
  const inner = createServer();
  const take = (request: IncomingMessage, answer: ServerResponse | Duplex) => {
    const { live, at } = known.get(request.socket)!;
    if (live.ended) return void answer.destroy();
    pass(self, live, at, request, answer).catch((error) => {
      options.log(`${at.host}: ${error.message}`, true);
      answer.destroy();
    });
  };
  inner.on("request", take);
  inner.on("upgrade", (request, socket) => take(request, socket));

  const whoami = (request: IncomingMessage) => tokenIn(request.headers["proxy-authorization"]);
  /** `/s/orders/v1/items` is `/v1/items` at the service `orders`. */
  async function straight(request: IncomingMessage, answer: ServerResponse | Duplex, say: Say) {
    const live = await welcome(tokenAmong(request), say);
    if (!live) return;
    const [, name = "", rest = ""] = /^\/s\/([^/?]+)(.*)$/.exec(request.url!) ?? [];
    const service = serviceNamed(live.session, name);
    const at = service && placeOf(service);
    if (!at) return void say(404, `There is no ${name} in this bundle that can be reached like this.\n`);
    const own = service.kind === "mcp" && /^\/?(\?|$)/.test(rest) ? service.http!.paths[0] : "";
    request.url = own ? own + rest.replace(/^\//, "") : rest.startsWith("/") ? rest : `/${rest}`;
    await pass(self, live, at, request, answer).catch(() => answer.destroy());
  }
  /** Every request is for the one service, and nobody has to say who they are. */
  async function single(request: IncomingMessage, answer: ServerResponse | Duplex, say: Say) {
    const { token, service } = options.only!;
    const live = await welcome(token, say);
    const at = live && placeOf(serviceNamed(live.session, service)!);
    if (at) await pass(self, live, at, request, answer).catch(() => answer.destroy());
  }
  const outer = createServer(async (request, answer) => {
    if (options.only) return single(request, answer, (status, text) => answer.writeHead(status).end(text));
    if (request.url?.startsWith("/s/"))
      return straight(request, answer, (status, text) => answer.writeHead(status).end(text));
    if (request.url?.startsWith("/"))
      return desk(request, answer, source, authority).catch((error) => {
        options.log(`${request.url}: ${error.message}`, true);
        answer.destroy();
      });
    const live = await welcome(whoami(request), (status, text) =>
      answer.writeHead(status, { "proxy-authenticate": 'Basic realm="Hirz"' }).end(text),
    );
    if (!live) return;
    if (!URL.canParse(request.url!)) return void answer.writeHead(400).end();
    const url = new URL(request.url!);
    if (url.protocol !== "http:") return void answer.writeHead(400).end("Use CONNECT for https.\n");
    request.url = url.pathname + url.search;
    const at = { host: url.hostname.toLowerCase(), port: Number(url.port || 80), tls: false };
    await pass(self, live, at, request, answer).catch(() => answer.destroy());
  });
  type Say = (status: number, text: string) => unknown;
  async function welcome(token: string | undefined, say: Say) {
    try {
      const live = token ? await enter(token) : undefined;
      if (live) return live;
      say(407, "This proxy needs the token of a session that runs.\n");
    } catch {
      say(503, "The server that knows the sessions does not answer.\n");
    }
  }

  outer.on("upgrade", (request, socket) => {
    socket.on("error", () => socket.destroy());
    const say: Say = (status, text) =>
      socket.end(`HTTP/1.1 ${status} Refused\r\ncontent-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    if (options.only) void single(request, socket, say);
    else if (request.url?.startsWith("/s/")) void straight(request, socket, say);
    else say(400, "Use CONNECT.\n");
  });
  outer.on("connect", async (request: IncomingMessage, socket: Socket, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const live = await welcome(whoami(request), (status, text) =>
      socket.end(
        `HTTP/1.1 ${status} ${status === 407 ? "Proxy Authentication Required" : "Service Unavailable"}\r\nproxy-authenticate: Basic realm="Hirz"\r\ncontent-length: ${text.length}\r\nconnection: close\r\n\r\n${text}`,
      ),
    );
    if (!live || socket.destroyed) return;
    const [, name = "", port = "443"] = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(request.url ?? "") ?? [];
    const at = { host: name.toLowerCase().replace(/\.$/, ""), port: Number(port), tls: true };
    const free = live.hold(() => socket.destroy());
    socket.once("close", free);
    if (head.length) socket.unshift(head);

    if (at.host.endsWith(inside)) {
      const service = serviceNamed(live.session, at.host.slice(0, -inside.length));
      if (!service?.socket) {
        const text = `There is no ${at.host.slice(0, -inside.length)} in this bundle.\n`;
        return void socket.end(`HTTP/1.1 404 Not Found\r\ncontent-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
      }
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      return void talk(self, live, service, socket);
    }
    const place = { host: at.host, port: at.port };
    // Nothing is put in and nothing is refused there, so nobody has to read it.
    if (!servicesAt(live.session, place).length && letThrough(live.session, place))
      return void through(live, at, socket);
    socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
    socket.once("data", async (first: Buffer) => {
      socket.pause();
      socket.unshift(first);
      // 22 is how every TLS connection begins. Anything else is taken for plain HTTP.
      if (first[0] !== 22) return void begin(socket, { live, at: { ...at, tls: false } });
      try {
        const secureContext = await authority.for(at.host);
        const own = new TLSSocket(socket, { isServer: true, secureContext, ALPNProtocols: ["http/1.1"] });
        own.on("error", () => socket.destroy());
        begin(own, { live, at });
      } catch (error) {
        options.log(`No certificate for ${at.host}: ${(error as Error).message}`, true);
        socket.destroy();
      }
    });
  });
  const begin = (socket: Duplex, what: { live: Live; at: Place }) => {
    known.set(socket, what);
    inner.emit("connection", socket);
  };
  async function through(live: Live, at: Place, socket: Socket) {
    const began = Date.now();
    const log = (outcome: Entry["outcome"], reason: string | null = null) =>
      self.log(live, {
        ...{ service: null, method: "CONNECT", target: `${at.host}:${at.port}`, tool: null, status: null },
        ...{ outcome, reason, ms: Date.now() - began },
      });
    try {
      const { connect } = await import("node:net");
      const other = connect({
        ...(await self.address(at, isUnnamed(live.session, at))),
        noDelay: true,
      });
      await new Promise<void>((done, fail) => {
        other.setTimeout(10_000, () => fail(new Error("It does not answer.")));
        other.once("connect", done).once("error", fail);
      });
      other.setTimeout(0);
      other.on("error", () => socket.destroy());
      other.once("close", () => socket.destroy());
      socket.once("close", () => other.destroy());
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      socket.pipe(other).pipe(socket);
      log("allowed");
    } catch (error) {
      const text = `${(error as Error).message}\n`;
      log("failed", (error as Error).message);
      socket.end(`HTTP/1.1 502 Bad Gateway\r\ncontent-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    }
  }

  const ready = new Promise<number>((done, fail) => {
    outer.once("error", fail);
    if (options.port === undefined) return done(0);
    outer.listen(options.port, options.hostname ?? "0.0.0.0", () => {
      done((outer.address() as { port: number }).port);
      source.hello({ fingerprint: authority.fingerprint }).catch(() => {});
    });
  });
  return Object.assign(self, {
    /** The port it listens on. */
    ready,
    sessions: () => lives.size,
    /** A connection that came some other way. */
    take: (stream: Duplex) => void outer.emit("connection", stream),
    async stop() {
      stopped = true;
      for (const clear of timers) clear();
      for (const live of [...lives.values()]) finish(live);
      outer.closeAllConnections();
      if (options.port !== undefined) await new Promise((done) => outer.close(done));
      await send();
    },
  });
}

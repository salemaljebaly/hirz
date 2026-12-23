import type { Duplex } from "node:stream";
import {
  Authority,
  carry,
  covering,
  type Far,
  isCarried,
  type Judge,
  type Local,
  newHostKey,
  type Requests,
  type Size,
  shellAt,
  signInAtServer,
  ssh,
  startProxy,
  type Track,
  type Watch,
  witness,
} from "@hirz/broker";
import { type AccountKind, accountKinds, type OpenService } from "@hirz/contracts";
import { newToken } from "@hirz/crypto";
import { azureFromApp, type Fetch, gcpFromKey, type Reach } from "@hirz/providers";
import { Refusal } from "../../core/errors";
import type { Opened } from "./open";

export type Road = { reach: Reach; send: Fetch };
/** What a door writes down, and what it asks before a command goes on. */
export type Book = {
  /** A place in the recording for one more connection. */
  begin(): Promise<Watch>;
  /** The credential as it is now. */
  open(): Promise<Opened>;
  endsAt: Date;
  /** Called when the session ends. The answer takes it back. */
  hold(stop: () => void): () => void;
};
export const isRequests = (kind: AccountKind) => accountKinds[kind].shape === "requests" || kind === "clickhouse";

/** The settings of a database or a server in the words of the doors. */
export function farOf({ kind, settings }: Opened): Far {
  const own = settings as Record<string, string | number | undefined>;
  const text = (name: string) => (own[name] === undefined ? null : String(own[name]));
  return {
    ...{ host: text("host")!, port: Number(own.port), tls: own.tls !== "off" && own.tls !== undefined, ca: text("ca") },
    trust: own.tls === "trust",
    // MongoDB asks for the database where the user is known, and the client names the others itself.
    database: (kind === "mongodb" ? text("signsInAt") : text("database")) ?? "",
    ...{ username: text("username") ?? "", password: text("password"), privateKey: text("privateKey") },
    hostKey: text("hostKey"),
  };
}
const way = ({ reach }: Road) => ({
  options: {},
  address: ({ host, port }: { host: string; port: number }) => reach(host, port),
});

/** One command or terminal at a server. It is signed in with the credential, and only its owner knows about that. */
export async function atServer(opened: Opened, road: Road) {
  const client = await signInAtServer(way(road), farOf(opened));
  return { client, close: () => void client.end() };
}

let hostKey: string | undefined;
/** What the server says it is to a program on somebody's own machine. It lives as long as the process. */
const ownKey = () => (hostKey ??= newHostKey());

/** A program of somebody's own, such as psql or ssh, that speaks its usual language through the session. */
export async function program(book: Book, road: Road, near: Duplex, watch: Watch, opened: Opened) {
  const { kind, hide } = opened;
  if (kind === "ssh") {
    const may = async (what: string) => {
      const why = watch.judge(what);
      if (why) throw new Error(why);
    };
    // A terminal and each command beside it have places of their own in the recording.
    let first: Watch | undefined = watch;
    let now = watch;
    const track = async (): Promise<Track> => {
      now = first ?? (await book.begin());
      first = undefined;
      return now.track;
    };
    const service = { socket: farOf(opened), hide };
    return ssh(way(road) as never, book, service, near, ownKey(), may, track);
  }
  if (!isCarried(kind)) throw new Refusal("invalid_request", `${accountKinds[kind].title} opens in the browser only.`);
  const free = book.hold(() => near.destroy());
  await carry(way(road) as never, kind, near, farOf(opened), hide, watch);
  free();
}

type Http = NonNullable<OpenService["http"]>;
const service = (name: string, http: Partial<Http>, hide: string[]): OpenService => ({
  ...{ id: name, name, kind: "http", problem: null, socket: null, ask: null, hook: null, hide },
  http: { hosts: [], headers: [], aws: null, replace: [], methods: [], paths: [], tools: [], ca: null, ...http },
});
const bearer = (value: string) => [{ name: "Authorization", value: `Bearer ${value}` }];
const azureHosts = {
  "https://management.azure.com": ["management.azure.com"],
  "https://graph.microsoft.com": ["graph.microsoft.com"],
  "https://vault.azure.net": ["*.vault.azure.net"],
  "https://storage.azure.com": ["**.core.windows.net"],
};
type Tokens = Map<string, ReturnType<typeof azureFromApp>>;

/** What the requests of a session go to, with the credential that each of them gets. */
async function servicesOf({ kind, settings, hide }: Opened, { send }: Road, tokens: Tokens): Promise<OpenService[]> {
  if (kind === "kubernetes") {
    const { url, token, ca } = settings as Opened<"kubernetes">["settings"];
    const { host, port } = new URL(url);
    return [service("one", { hosts: [port ? host : `${host}:443`], headers: bearer(token), ca: ca ?? null }, hide)];
  }
  if (kind === "clickhouse") {
    const own = settings as Opened<"clickhouse">["settings"];
    const headers = [
      { name: "X-ClickHouse-User", value: own.username },
      { name: "X-ClickHouse-Key", value: own.password },
    ];
    const host = `${own.tls === "off" ? "http://" : ""}${own.host}:${own.port}`;
    return [service("one", { hosts: [host], headers, ca: own.ca ?? null }, hide)];
  }
  if (kind === "aws-iam") {
    const { keyId, secretKey, sessionToken } = settings as Opened<"aws-iam">["settings"];
    const hosts = ["**.amazonaws.com", "**.amazonaws.com.cn", "**.api.aws"];
    return [service("aws", { hosts, aws: { keyId, secretKey, sessionToken: sessionToken ?? null } }, hide)];
  }
  const tokenFor = async (name: string, make: () => ReturnType<typeof azureFromApp>) => {
    const from = tokens.get(name) ?? make();
    tokens.set(name, from);
    return (await from()).token;
  };
  if (kind === "azure-cli") {
    const { tenant, clientId, clientSecret } = settings as Opened<"azure-cli">["settings"];
    const app = { tenantId: tenant, clientId, clientSecret };
    const all = await Promise.allSettled(
      Object.entries(azureHosts).map(async ([resource, hosts]) => {
        const token = await tokenFor(resource, () => azureFromApp(app, resource, send));
        return service(new URL(resource).hostname, { hosts, headers: bearer(token) }, [...hide, token]);
      }),
    );
    const [first] = all;
    if (first?.status === "rejected") throw first.reason;
    const found = all.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
    return [...found, service("sign-in", { hosts: ["login.microsoftonline.com"] }, hide)];
  }
  const { key } = settings as Opened<"gcp-service-account">["settings"];
  const token = await tokenFor("google", () => gcpFromKey(JSON.parse(key), send));
  return [service("google", { hosts: ["**.googleapis.com"], headers: bearer(token) }, [...hide, token])];
}

const json = (status: number, body: object): Local => ({
  status,
  headers: { "content-type": "application/json", connection: "close" },
  body: JSON.stringify(body),
});
/** The program of Azure wants to sign in. It gets a word that opens nothing, and the real one is put in on the way out. */
const signIn = (path: string): Local | undefined =>
  /\/oauth2\/(v2\.0\/)?token$/.test(path)
    ? json(200, { token_type: "Bearer", expires_in: 3599, ext_expires_in: 3599, access_token: "hirz" })
    : undefined;

/** A statement of ClickHouse, which may stand in the address and in the body. What comes after it is data. */
export function statementOf(url: string, body: Buffer | undefined): string {
  const said = new URL(url).searchParams.get("query") ?? "";
  const text = `${said}${said ? "\n" : ""}${body?.subarray(0, 200_000).toString() ?? ""}`.trim();
  return /^insert\s[^;]*?\b(?:format\s+\w+|values)\b/i.exec(text)?.[0] ?? text;
}

export type Desk = { take(stream: Duplex): void; stop(): Promise<void>; token: string; certificate: string };
/**
 * A session with something that speaks HTTP. The programs for clouds go
 * through a proxy that only this session has, and the others get an address on
 * their own machine.
 */
export async function requests(book: Book, road: Road, kind: AccountKind, log: (text: string) => void): Promise<Desk> {
  const token = newToken("hzx");
  const authority = await Authority.make("Hirz session");
  const single = kind === "kubernetes" || kind === "clickhouse";
  const tokens: Tokens = new Map();
  let last: OpenService[] | undefined;
  const watch: Requests = {
    reads: kind === "clickhouse",
    async begin({ method, url, body }) {
      const { track, judge } = await book.begin();
      const command = kind === "clickhouse" ? statementOf(url, body) : `${method} ${url}`;
      track("request", JSON.stringify({ method, url }));
      return { track, judge, command };
    },
    ...(kind === "kubernetes" && {
      says: (code, message) => ({ ...{ kind: "Status", apiVersion: "v1", status: "Failure" }, message, code }),
    }),
    ...(kind === "azure-cli" && {
      answer: async ({ host }, path) => (host === "login.microsoftonline.com" ? signIn(path) : undefined),
    }),
  };
  const proxy = startProxy({
    ...{ authority, sshKey: "", watch, log, reach: road.reach },
    ...(single && { only: { token, service: "one" } }),
    source: {
      async open() {
        last = await servicesOf(await book.open(), road, tokens);
        return {
          ...{ id: token, name: "session", holder: { kind: "user", id: "", name: "" }, revision: "1" },
          ...{ expiresAt: book.endsAt.toISOString(), elsewhere: "refuse", hosts: [], services: last },
        };
      },
      check: async (ids) => ids.map((id) => ({ id, revision: "1" })),
      ask: async () => ({ state: "refused", note: null }) as never,
      report: async () => undefined,
      hello: async () => undefined,
      setUp: () => Promise.reject(new Error("There is nothing to set up here.")),
      child: () => Promise.reject(new Error("There are no children here.")),
      leave: () => Promise.reject(new Error("The session ends elsewhere.")),
      isOver: (error) => error instanceof Refusal && error.code === "not_signed_in",
    },
  });
  const free = book.hold(() => void proxy.stop());
  return {
    ...{ token, certificate: authority.certificate, take: (stream) => proxy.take(stream) },
    stop: async () => {
      free();
      await proxy.stop();
    },
  };
}

/** A shell with a terminal, for somebody in front of a browser. */
export async function terminal(
  opened: Opened,
  road: Road,
  near: Duplex,
  { track, judge }: { track: Track; judge: Judge },
  size: Size,
) {
  const why = judge("A shell");
  if (why) throw new Refusal("not_allowed", why);
  const { client, close } = await atServer(opened, road);
  const tall = ({ columns, rows }: Size) => track("size", `${columns}x${rows}`);
  void tall(size);
  const channel = await shellAt(client, size);
  near.pipe(witness(track, "in")).pipe(channel);
  channel.pipe(covering(opened.hide)).pipe(witness(track, "out")).pipe(near);
  channel.once("exit", (code: number | null) => void track("answer", String(code ?? "")));
  channel.once("close", close);
  near.once("close", close);
  channel.on("error", () => near.destroy());
  return {
    resize(next: Size) {
      void tall(next);
      channel.setWindow(next.rows, next.columns, 0, 0);
    },
  };
}

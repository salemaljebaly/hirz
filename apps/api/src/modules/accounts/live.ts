import { coverText, runAt, type Size } from "@hirz/broker";
import { accountKinds } from "@hirz/contracts";
import { hasConsole, openConsole, type Table } from "@hirz/providers/consoles";
import type { ScreenInput } from "@hirz/screen";
import { SocketStream } from "@hirz/tunnel";
import { callerAddress } from "@hirz/tunnel/network";
import type { ServerWebSocket } from "bun";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { reasonOf } from "../connections";
import { atServer, isRequests, program, terminal } from "./doors";
import type { Opened } from "./open";
import { isScreen, screenOf, screenSize } from "./screens";
import { type Visit, visitsOf } from "./visits";

/** What comes and goes besides the bytes of a connection, as JSON in text messages. */
type FromThem = { took?: number; size?: Size; run?: number; text?: string; input?: ScreenInput[] };
type Wish = {
  token: string;
  way: (typeof accountWaysHere)[number];
  size: Size;
  screen: ReturnType<typeof screenSize>;
  ip: string;
  client: string | null;
};
const accountWaysHere = ["program", "terminal", "statements", "screen"] as const;
export type LiveData = { live: Live };
export type Socket = ServerWebSocket<LiveData>;
export const livePath = "/v1/session-stream";
const protocol = "hirz";

/** Rows for a person to read, and never so many that a browser cannot show them. */
export const mostRows = 1000;
const [longestCell, longestAnswer] = [20_000, 4_000_000];
function fitting(tables: Table[]): Table[] {
  let left = longestAnswer;
  return tables.map((table) => {
    const rows: Table["rows"] = [];
    for (const row of table.rows) {
      if (left <= 0) break;
      const cut = row.map((cell) => (cell && cell.length > longestCell ? `${cell.slice(0, longestCell)}…` : cell));
      left -= cut.reduce((sum, cell) => sum + (cell?.length ?? 4) + 3, 0);
      rows.push(cut);
    }
    return { ...table, rows, more: table.more || rows.length < table.rows.length };
  });
}
export const loginOf = ({ settings }: Opened) => {
  const own = settings as { username: string; password?: string; privateKey?: string };
  return { username: own.username, password: own.password ?? own.privateKey ?? "" };
};

type Ran = { tables: Table[] } | { output: string; code: number | null; more: boolean };
/** Something that runs one command after the other, for the editor in the browser and for agents. */
export async function runner(visit: Visit) {
  const { kind, road } = visit;
  const { track, judge } = await visit.begin();
  const opened = await visit.open();
  const cover = coverText(opened.hide);
  const base =
    kind === "ssh"
      ? await atServer(opened, road).then(({ client, close }) => ({
          close,
          run: async (text: string): Promise<Ran> => {
            const { output, ...rest } = await runAt(client, text, 1_000_000, () => undefined);
            return { output: cover(output), ...rest };
          },
        }))
      : hasConsole(kind)
        ? await openConsole(kind, opened.settings, loginOf(opened), road).then(({ close, run }) => ({
            close,
            run: async (text: string): Promise<Ran> =>
              JSON.parse(cover(JSON.stringify({ tables: fitting(await run(text, mostRows)) }))),
          }))
        : undefined;
  if (!base) throw new Refusal("invalid_request", `Nobody can type commands for ${accountKinds[kind].title} here.`);
  return {
    async run(text: string): Promise<Ran> {
      const why = judge(text);
      if (why) throw new Refusal("not_allowed", why);
      try {
        const answer = await base.run(text);
        void track("answer", JSON.stringify(answer));
        return answer;
      } catch (error) {
        const message = cover((error as Error).message);
        void track("error", message);
        throw new Refusal("provider_failed", message);
      }
    },
    close: () => void Promise.resolve(base.close()).catch(() => undefined),
  };
}

/** One web socket of a session. */
class Live {
  #socket: Socket | undefined;
  #stream: SocketStream | undefined;
  #resize: ((size: Size) => void) | undefined;
  #runner: Awaited<ReturnType<typeof runner>> | undefined;
  #screen: Awaited<ReturnType<typeof screenOf>> | undefined;
  #free: (() => void) | undefined;
  #busy = false;
  constructor(
    private readonly services: Services,
    private readonly wish: Wish,
  ) {}
  #say(what: object) {
    this.#socket?.send(JSON.stringify(what));
  }
  async open(socket: Socket) {
    this.#socket = socket;
    try {
      await this.#begin(socket);
    } catch (error) {
      const known = error instanceof Refusal;
      if (!known) this.services.log.error("A session could not be opened", { error });
      this.close(reasonOf(error));
    }
  }
  /** Says why, and hangs up. */
  close(reason?: string) {
    if (reason) this.#say({ end: reason });
    this.#socket?.close(1000);
    this.closed();
  }
  closed() {
    this.#free?.();
    this.#free = undefined;
    this.#runner?.close();
    this.#stream?.over();
    this.#screen?.close();
    this.#socket = undefined;
  }

  async #begin(socket: Socket) {
    const { wish } = this;
    const visit = await visitsOf(this.services).enter(wish.token, wish);
    const { title, shape } = accountKinds[visit.kind];
    this.#free = visit.hold(() => this.close(`ended:${visit.ended}`));
    const near = () => {
      this.#stream = new SocketStream({ send: (data) => socket.send(data), close: () => socket.close(1000) });
      this.#stream.on("error", () => undefined);
      return this.#stream;
    };
    if (wish.way === "statements") {
      this.#runner = await runner(visit);
      return this.#say({ ready: true, title });
    }
    if (wish.way === "program" && isRequests(visit.kind)) {
      const desk = await visit.desk();
      const single = visit.kind === "kubernetes" || visit.kind === "clickhouse";
      desk.take(near());
      return this.#say({ ready: true, title, ...(!single && { token: desk.token, certificate: desk.certificate }) });
    }
    const watch = await visit.begin();
    const opened = await visit.open();
    if (wish.way === "terminal") {
      if (shape !== "terminal") throw new Refusal("invalid_request", `${title} has no terminal.`);
      const { resize } = await terminal(opened, visit.road, near(), watch, wish.size);
      this.#resize = resize;
      return this.#say({ ready: true, title });
    }
    if (wish.way === "screen") {
      if (!isScreen(opened)) throw new Refusal("invalid_request", `${title} has no screen.`);
      const screen = await screenOf(opened, visit.road, wish.screen, watch.track, {
        ready: (size) => this.#say({ ready: true, title, ...size }),
        picture: (bytes) => socket.send(bytes as Uint8Array<ArrayBuffer>),
        over: (problem) => this.close(problem),
      });
      if (this.#socket) this.#screen = screen;
      else screen.close();
      return;
    }
    const stream = near();
    this.#say({ ready: true, title });
    await program(visit, visit.road, stream, watch, opened);
  }

  message(data: string | Buffer) {
    if (typeof data !== "string") return void this.#stream?.arrive(data);
    let said: FromThem;
    try {
      said = JSON.parse(data);
    } catch {
      return this.close("This is no message of a session.");
    }
    if (said.took) (this.#screen ?? this.#stream)?.took(said.took);
    if (Array.isArray(said.input)) this.#screen?.input(said.input);
    if (said.size) this.#resize?.(sizeOf(said.size));
    if (said.run !== undefined && said.text) void this.#run(said.run, said.text);
  }
  async #run(run: number, text: string) {
    // One after the other, as in every console. Whoever sends two at once made a mistake.
    if (!this.#runner || this.#busy) return this.#say({ run, error: "One command runs already." });
    this.#busy = true;
    const began = Date.now();
    try {
      this.#say({ run, ...(await this.#runner.run(text)), ms: Date.now() - began });
    } catch (error) {
      const refused = error instanceof Refusal && error.code === "not_allowed";
      this.#say({ run, error: reasonOf(error), ...(refused && { refused }), ms: Date.now() - began });
    } finally {
      this.#busy = false;
    }
  }
}
const between = (value: unknown, usual: number) => Math.min(500, Math.max(1, Math.trunc(Number(value)) || usual));
const sizeOf = (size: Partial<Record<keyof Size, unknown>>): Size => ({
  ...{ columns: between(size.columns, 80), rows: between(size.rows, 24) },
});

/**
 * Takes a request that wants to become a connection of a session. The token
 * stands where a browser can put it, which is not the address: that ends up
 * in logs.
 */
export function takeLive(
  services: Services,
  request: Request,
  server: Bun.Server<LiveData>,
): Response | undefined | false {
  const url = new URL(request.url);
  if (url.pathname !== livePath) return false;
  const asked = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((one) => one.trim());
  const token = asked.find((one) => one.startsWith("hzv_"));
  const way = accountWaysHere.find((one) => one === url.searchParams.get("way"));
  if (!token || !way) return new Response("Say which session this is.", { status: 400 });
  const wish: Wish = {
    ...{ token, way, size: sizeOf(Object.fromEntries(url.searchParams)) },
    screen: screenSize(url.searchParams.get("width"), url.searchParams.get("height")),
    ip: callerAddress(
      server.requestIP(request)?.address,
      request.headers.get("x-forwarded-for"),
      services.settings.HIRZ_TRUSTED_PROXIES,
    ),
    client: request.headers.get("user-agent"),
  };
  const taken = server.upgrade(request, {
    data: { live: new Live(services, wish) },
    headers: { "sec-websocket-protocol": protocol },
  });
  return taken ? undefined : new Response("This is a web socket.", { status: 426, headers: { upgrade: "websocket" } });
}

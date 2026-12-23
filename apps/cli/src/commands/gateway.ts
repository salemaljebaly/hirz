import { hostname } from "node:os";
import { ApiError, contract } from "@hirz/contracts";
import { makeRelay, type RelayData, readRule, startGateway } from "@hirz/tunnel";
import { command } from "../command";
import { exits, Stop, usage } from "../output";
import { version } from "../version";

const rulesOf = (texts: string[]) =>
  texts
    .flatMap((text) => text.split(","))
    .filter((text) => text.trim())
    .map((text) => {
      try {
        return readRule(text);
      } catch (error) {
        throw usage((error as Error).message);
      }
    });
/** Runs until it is told to stop, or until it cannot go on. */
const untilStopped = (stop: () => unknown, done: Promise<unknown> = new Promise(() => {})) =>
  new Promise<void>((end, fail) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => Promise.resolve(stop()).then(() => end()));
    done.catch(fail);
  });

export const gateway = command({
  name: "gateway",
  about: "Let the server reach what is inside this network. No port is opened",
  options: {
    name: { type: "string", about: "What this one is called in the dashboard. The name of the machine by default" },
    allow: {
      type: "string",
      multiple: true,
      about: "Where it may go: db.internal:5432, *.internal, 10.0.0.0/8:5432. Anywhere but this machine by default",
    },
  },
  examples: ["HIRZ_GATEWAY_TOKEN=hzg_… hirz gateway", "hirz gateway --allow db.internal:5432 --allow 10.1.0.0/16"],
  async run(context, args, options) {
    const { out, env } = context;
    if (args.length) throw usage("`hirz gateway` takes no arguments.");
    const token = env.HIRZ_GATEWAY_TOKEN;
    if (!token)
      throw new Stop(
        "The gateway has no token.",
        "no_token",
        exits.usage,
        "Make a gateway in the dashboard and set HIRZ_GATEWAY_TOKEN.",
      );
    const { server, open } = context;
    const running = startGateway({
      rules: rulesOf([env.HIRZ_GATEWAY_ALLOW ?? "", ...(options.allow ?? [])]),
      log: (text) => out.note(`${new Date().toISOString()} ${text}`),
      isOver: (error) => error instanceof ApiError && error.code === "not_signed_in",
      async hello(hello) {
        const body = { token, name: options.name ?? env.HIRZ_GATEWAY_NAME ?? hostname(), version, ...hello };
        const { relay, ...rest } = await open(
          contract.gateways.hello,
          { body },
          { signal: AbortSignal.timeout(10_000) },
        );
        return { ...rest, relay: relay ?? server };
      },
    });
    await untilStopped(running.stop, running.done);
  },
});

export const relay = command({
  name: "relay",
  about: "Run a relay of your own between a server and its gateways. It cannot read what passes",
  options: { port: { type: "string", about: "Where it listens (4100)" } },
  examples: ["HIRZ_RELAY_SECRET=… hirz relay --port 4100"],
  async run({ out, env }, _args, options) {
    const secret = env.HIRZ_RELAY_SECRET;
    if (!secret || secret.length < 32)
      throw new Stop(
        "Set HIRZ_RELAY_SECRET to the same 32 characters or more as at the server.",
        "no_secret",
        exits.usage,
      );
    const port = Number(options.port ?? env.PORT ?? 4100);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw usage("A port is a number up to 65535.");
    const relay = makeRelay(secret);
    const server = Bun.serve<RelayData>({
      port,
      fetch(request, self) {
        if (new URL(request.url).pathname === "/health") return Response.json({ ok: true });
        const answer = relay.take(request, self);
        return answer === false ? new Response(null, { status: 404 }) : answer;
      },
      websocket: relay.websocket,
    });
    out.note(`The relay listens on port ${server.port}.`);
    await untilStopped(async () => {
      relay.stop();
      await server.stop(true);
    });
  },
});

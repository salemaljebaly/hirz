import { basename } from "node:path";
import { type AccountSessionEnd, ApiError, accountKinds, contract } from "@hirz/contracts";
import { joinSession, sessionDoor } from "@hirz/tunnel";
import { type Context, command } from "../command";
import { exits, put, Stop, usage } from "../output";
import { endOf, Programs } from "../program";
import { portOf, untilStopped } from "../service";
import { folderForNow } from "../store";
import { hasWay, wayTo } from "./connect-ways";

const { accounts, accountSessions } = contract;
const ends: Record<AccountSessionEnd, string> = {
  closed: "The session was closed.",
  stopped: "Somebody ended this session.",
  time: "The time of this session is over.",
  idle: "Nothing happened for a while, so the session ended.",
  full: "The recording is full, so the session ended.",
  rights: "You may not use this account any more.",
  changed: "The account was changed, so the session ended.",
  failed: "The session could not be recorded any more, so it ended.",
};
const wordsFor = (why: string) => ends[why.replace("ended:", "") as AccountSessionEnd] ?? why;

/** The programs that belong to ssh read where to go from a file. */
const ofSsh = new Set(["ssh", "scp", "sftp"]);

/** A terminal at the server in the terminal that one sits in. */
async function terminal({ server, out }: Context, token: string) {
  const { stdin, stdout } = process;
  const size = () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  const { stream, over, say } = await joinSession({ url: server, token, way: "terminal", size: size() });
  const resize = () => say({ size: size() });
  stdout.on("resize", resize);
  stdin.setRawMode?.(true);
  stream.on("data", (part: Buffer) => void put("stdout", part));
  stream.on("error", () => {});
  stdin.on("data", (part: Buffer) => void stream.write(part));
  stdin.resume();
  try {
    const why = await over;
    if (why) out.note(`\r\n${wordsFor(why)}`);
  } finally {
    stdin.setRawMode?.(false);
    stdin.pause();
    stdout.off("resize", resize);
  }
}

export const connect = command({
  name: "connect",
  about: "Open a server, a database or a cloud without getting its password. The session is recorded",
  takes: "[<account>] [-- <program> [arguments]]",
  options: {
    reason: { type: "string", about: "Why you need it. Some accounts ask" },
    run: { type: "string", about: "Run this one command or statement, print the answer, and end" },
    port: { type: "string", about: "The port on this machine that leads there. A free one by default" },
    wait: { type: "boolean", about: "Start no program, and keep the port open until Ctrl+C" },
  },
  examples: [
    "hirz connect",
    "hirz connect shop-db",
    "hirz connect web-1 -- scp report.pdf web-1:/tmp/",
    'hirz connect shop-db --run "select count(*) from orders"',
    "hirz connect aws-prod -- aws s3 ls",
    "hirz connect shop-db -- pg_dump {url}",
  ],
  async run(context, [name, ...args], options) {
    const { out, project, call, server } = context;
    if (!name) {
      const { items } = await call(accounts.list, { project });
      const mine = items.filter(({ mayStart }) => mayStart);
      return out.print(mine, () =>
        out.table(
          mine.map((one) => [
            one.name,
            accountKinds[one.kind].title,
            `${one.environment}:${one.path}`,
            one.description,
          ]),
          ["NAME", "KIND", "PLACE", ""],
        ),
      );
    }
    const account = await call(accounts.get, { project, account: name });
    const { title } = accountKinds[account.kind];
    if (options.run === undefined && !hasWay(account.kind)) {
      const at = `${server}/projects/${project}/accounts`;
      throw new Stop(`${title} opens in the browser only.`, "browser_only", exits.usage, `Go to ${at}`);
    }
    const { session, token } = await call(accountSessions.start, {
      project,
      account: name,
      body: { ...(options.reason && { reason: options.reason }) },
    });
    const at = { project, session: session.id };
    const end = async () => {
      for (let tries = 0; tries < 3; tries++)
        try {
          return void (await call(accountSessions.end, at));
        } catch (error) {
          if (error instanceof ApiError && error.status > 0 && error.status < 500) return;
          await Bun.sleep(500 * (tries + 1));
        }
      out.note(`The server does not answer. The session ends by itself at ${session.endsAt}.`);
    };
    const { folder, remove } = folderForNow("hirz-connect");
    let door: Awaited<ReturnType<typeof sessionDoor>> | undefined;
    let timer: Timer | undefined;
    try {
      if (options.run !== undefined) {
        const answer = await call(accountSessions.run, { ...at, body: { command: options.run } });
        out.print(answer, answer.output);
        if (answer.more) out.note("There is more than this. It was cut.");
        return answer.code ?? exits.ok;
      }
      if (account.kind === "ssh" && !args.length && !options.wait) {
        if (process.stdin.isTTY) return await terminal(context, token);
        throw usage("Name a program after `--`, or use --run. A terminal opens only where a person sits.");
      }

      const told = new Set<string>();
      const tell = (why: string) => {
        if (!told.has(why)) out.note(wordsFor(why));
        told.add(why);
      };
      // The first connection says whether it works, before any program finds out that it does not.
      const first = await joinSession({ url: server, token, way: "program" });
      first.stream.on("error", () => {});
      first.close();
      const port = portOf(options.port, 0);
      door = await sessionDoor({ url: server, token }, tell, port);
      const here = {
        ...{ account, host: "127.0.0.1", port: door.port, hello: first.hello },
        ...{ folder, shell: context.env.SHELL },
      };
      const way = wayTo(here);
      const found = way.usual.find(([program]) => Bun.which(program!));
      const wanted = args.length ? args : options.wait ? undefined : found;
      if (!wanted) {
        const known = way.usual.map(([program]) => program).join(" or ");
        if (known && !options.wait) out.note(`${known} is not on this machine, so nothing was started.`);
        const until = { host: here.host, port: door.port, url: way.url, endsAt: session.endsAt };
        out.print({ session: session.id, ...until, environment: way.env }, () =>
          [`${out.bold(name)} is at ${way.url}`, out.dim(`Until ${session.endsAt}, or until Ctrl+C.`)].join("\n"),
        );
        const over = new Promise<void>((done) => {
          timer = setInterval(async () => {
            const now = await call(accountSessions.get, at).catch(() => undefined);
            if (now?.state !== "ended") return;
            tell(`ended:${now.ended?.why}`);
            done();
          }, 5000);
        });
        await Promise.race([untilStopped(() => {}), over]);
        return;
      }
      const [program = "", ...rest] = wanted.map((arg) =>
        arg.replaceAll("{host}", here.host).replaceAll("{port}", String(door!.port)).replaceAll("{url}", way.url),
      );
      const own = account.kind === "ssh" && ofSsh.has(basename(program).replace(/\.exe$/, ""));
      if (way.first && Bun.which(way.first[0]!)) {
        const before = Bun.spawn(way.first, { env: { ...context.env, ...way.env }, stdout: "ignore", stderr: "pipe" });
        const problem = await new Response(before.stderr).text();
        if (await before.exited) out.note(problem.trim().split("\n").at(-1) ?? "It could not sign in.");
      }
      const all = [program, ...(own ? ["-F", way.env.HIRZ_SSH_CONFIG!] : []), ...rest];
      const programs = new Programs(context, all, { "no-mask": true, "allow-loader-names": true });
      return await endOf(programs.start(way.env));
    } finally {
      clearInterval(timer);
      door?.close();
      remove();
      await end();
    }
  },
});

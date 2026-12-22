import { constants } from "node:os";
import { command } from "../command";
import { defaultHours, load } from "../load";
import { Stop, usage } from "../output";

/**
 * Names that change how a program is loaded. Whoever may write secrets could
 * run code on this computer with them, so they are left out unless asked for.
 */
const loaders =
  /^(LD_(PRELOAD|LIBRARY_PATH|AUDIT)|DYLD_.*|NODE_OPTIONS|BUN_OPTIONS|BASH_ENV|ENV|PATH|IFS|SHELLOPTS|PYTHON(STARTUP|PATH|HOME)|PERL5(OPT|LIB)|RUBY(OPT|LIB)|(JAVA|JDK_JAVA)_(TOOL_)?OPTIONS|GIT_SSH(_COMMAND)?|GIT_EXTERNAL_DIFF|HIRZ_.*)$/;
const passed = ["SIGTERM", "SIGHUP", "SIGQUIT", "SIGUSR1", "SIGUSR2", "SIGINT"] as const;

export const run = command({
  name: "run",
  about: "Start a program with the secrets as environment variables. No file is written",
  takes: "-- <program> [arguments]",
  options: {
    watch: { type: "boolean", short: "w", about: "Start it again when a secret changes" },
    every: { type: "string", about: "With --watch: look for changes this often, in seconds (10)" },
    "offline-hours": {
      type: "string",
      about: `When the server is down, use the last values for this long (${defaultHours}). 0 keeps nothing`,
    },
    "keep-own": { type: "boolean", about: "Variables that are set already win over the secrets" },
    "allow-loader-names": { type: "boolean", about: "Also pass names like PATH and NODE_OPTIONS" },
  },
  examples: ["hirz run -- npm start", "hirz run --watch -e staging -- bun dev"],
  async run(context, args, options) {
    const { out, env } = context;
    if (!args.length) throw usage("Name a program after `--`, like `hirz run -- npm start`.");
    const hours = Number(options["offline-hours"] ?? env.HIRZ_OFFLINE_HOURS ?? defaultHours);
    const every = Number(options.every ?? 10);
    if (!(hours >= 0) || !(every >= 1)) throw usage("Hours and seconds are numbers.");
    const secret = await context.token();
    const place = {
      call: context.call,
      server: context.server,
      project: context.project,
      place: context.place,
    } as never;
    let loaded = await load(place, hours, secret);
    if (loaded.from === "cache") out.note("The server cannot be reached. Using the last values this computer has.");

    const start = () => {
      const left: string[] = [];
      const values = Object.fromEntries(
        Object.entries(loaded.values).filter(([name]) => {
          const fine = options["allow-loader-names"] || !loaders.test(name);
          if (!fine) left.push(name);
          return fine;
        }),
      );
      if (left.length)
        out.note(
          `Left out ${left.join(", ")}: these change how programs are loaded. --allow-loader-names passes them.`,
        );
      const { HIRZ_TOKEN: _, ...own } = env;
      try {
        return Bun.spawn(args, {
          stdio: ["inherit", "inherit", "inherit"],
          env: options["keep-own"] ? { ...values, ...own } : { ...own, ...values },
        });
      } catch {
        throw new Stop(`${args[0]} could not be started.`, "no_program", 127);
      }
    };
    let child = start();
    let again = false;
    // A terminal sends Ctrl+C to the program as well, so it must not get it twice.
    const forward = (signal: NodeJS.Signals) => {
      if (signal === "SIGINT" && process.stdin.isTTY) return;
      child.kill(signal);
    };
    for (const signal of passed) process.on(signal, forward);

    const watch = async () => {
      for (;;) {
        await Bun.sleep(every * 1000);
        try {
          const next = await load(place, hours, secret);
          if (next.from !== "server" || next.etag === loaded.etag) continue;
          loaded = next;
        } catch (error) {
          out.problem(error);
          continue;
        }
        out.note("Secrets changed. Starting again.");
        again = true;
        child.kill("SIGTERM");
        const old = child;
        const timer = setTimeout(() => old.kill("SIGKILL"), 10_000);
        await old.exited;
        clearTimeout(timer);
      }
    };
    if (options.watch) void watch();
    for (;;) {
      const code = await child.exited;
      if (again) {
        again = false;
        child = start();
        continue;
      }
      const signal = child.signalCode;
      return signal ? 128 + (constants.signals[signal as NodeJS.Signals] ?? 0) : code;
    }
  },
});

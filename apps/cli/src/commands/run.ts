import { constants } from "node:os";
import { copyHidden, hidden, isLoader, missing } from "@hirz/machine";
import { command } from "../command";
import { defaultHours, load } from "../load";
import { exits, Stop, usage } from "../output";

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
    need: { type: "string", multiple: true, about: "End with an error when one of these is missing or empty: A,B" },
    mask: { type: "boolean", about: "Hide the values in what the program prints. In a CI job this is always so" },
    "no-mask": { type: "boolean", about: "Do not hide them, also not in a CI job" },
    "keep-own": { type: "boolean", about: "Variables that are set already win over the secrets" },
    "allow-loader-names": { type: "boolean", about: "Also pass names like PATH and NODE_OPTIONS" },
  },
  examples: [
    "hirz run -- npm start",
    "hirz run --watch -e staging -- bun dev",
    "hirz run --need DB_URL,API_KEY -- ./deploy.sh",
  ],
  async run(context, args, options) {
    const { out, env } = context;
    if (!args.length) throw usage("Name a program after `--`, like `hirz run -- npm start`.");
    const hours = Number(options["offline-hours"] ?? env.HIRZ_OFFLINE_HOURS ?? defaultHours);
    const every = Number(options.every ?? 10);
    if (!(hours >= 0) || !(every >= 1)) throw usage("Hours and seconds are numbers.");
    const secret = await context.lasting();
    const place = {
      call: context.call,
      server: context.server,
      project: context.project,
      place: context.place,
    };
    let loaded = await load(place, hours, secret);
    if (loaded.from === "cache") out.note("The server cannot be reached. Using the last values this computer has.");

    const gone = missing([options.need ?? [], env.HIRZ_NEED ?? ""].flat().join(","), loaded.values);
    if (gone.length)
      throw new Stop(`Missing or empty in ${place.project}: ${gone.join(", ")}.`, "secret_missing", exits.notFound);
    const mask = !options["no-mask"] && (options.mask || !!env.CI);
    let told = false;

    const start = () => {
      const left: string[] = [];
      const values = Object.fromEntries(
        Object.entries(loaded.values).filter(([name]) => {
          const fine = options["allow-loader-names"] || !isLoader(name);
          if (!fine) left.push(name);
          return fine;
        }),
      );
      if (left.length)
        out.note(
          `Left out ${left.join(", ")}: these change how programs are loaded. --allow-loader-names passes them.`,
        );
      const { HIRZ_TOKEN: _, HIRZ_ID_TOKEN: __, HIRZ_CLIENT_SECRET: ___, ...own } = env;
      const all = options["keep-own"] ? { ...values, ...own } : { ...own, ...values };
      try {
        if (!mask)
          return Object.assign(Bun.spawn(args, { stdio: ["inherit", "inherit", "inherit"], env: all }), {
            copied: undefined,
          });
        const { texts, shown } = hidden(values);
        if (shown.length && !told) out.note(`Too short or too common to hide in the output: ${shown.join(", ")}.`);
        told = true;
        const child = Bun.spawn(args, { stdio: ["inherit", "pipe", "pipe"], env: all });
        const copied = Promise.all([
          copyHidden(child.stdout, texts, (part) => Bun.write(Bun.stdout, part)),
          copyHidden(child.stderr, texts, (part) => Bun.write(Bun.stderr, part)),
        ]);
        return Object.assign(child, { copied });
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
      await child.copied;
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

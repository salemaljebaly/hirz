import { missing } from "@hirz/machine";
import { command } from "../command";
import { defaultHours, load } from "../load";
import { exits, Stop, usage } from "../output";
import { endOf, Programs, programOptions } from "../program";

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
    ...programOptions,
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
    const programs = new Programs(context, args, options);
    let child = programs.start(loaded.values);
    let again = false;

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
      const code = await endOf(child);
      if (!again) return code;
      again = false;
      child = programs.start(loaded.values);
    }
  },
});

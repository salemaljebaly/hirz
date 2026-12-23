import { missing } from "@hirz/machine";
import { type Context, command, type Options } from "../command";
import { HeldFiles, pathsOf } from "../held-files";
import { defaultHours, type Loaded, load } from "../load";
import { exits, Stop, usage } from "../output";
import { endOf, Programs, programOptions } from "../program";

export const runOptions = {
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
} as const satisfies Options;
type Asked = Partial<Record<Exclude<keyof typeof runOptions, "need" | "every" | "offline-hours">, boolean>> & {
  need?: string[];
  every?: string;
  "offline-hours"?: string;
};
/** What a program needs around it besides its secrets: more variables and arguments, and something to put away afterwards. */
export type Around = (
  loaded: Loaded,
  held: () => HeldFiles,
) => Promise<{ env: Record<string, string>; words: string[]; end: () => Promise<void> }>;

export async function runWith(context: Context, args: string[], options: Asked, around?: Around) {
  const { out, env } = context;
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
  /** One time from the start of the program to its end, with everything that belongs to it. */
  const once = async (started: (child: ReturnType<Programs["start"]>) => void) => {
    let held: HeldFiles | undefined;
    const files = () => (held ??= new HeldFiles(env));
    let more: Awaited<ReturnType<Around>> | undefined;
    try {
      const paths = Object.keys(loaded.files).length ? pathsOf(loaded, files()) : {};
      more = await around?.(loaded, files);
      const child = programs.start(loaded.values, { ...paths, ...more?.env }, more?.words);
      started(child);
      return await endOf(child);
    } finally {
      await more?.end();
      held?.remove();
    }
  };
  let child: ReturnType<Programs["start"]> | undefined;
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
      const old = child;
      if (!old) continue;
      old.kill("SIGTERM");
      const timer = setTimeout(() => old.kill("SIGKILL"), 10_000);
      await old.exited;
      clearTimeout(timer);
    }
  };
  if (options.watch) void watch();
  for (;;) {
    const code = await once((started) => (child = started));
    if (!again) return code;
    again = false;
  }
}
export const run = command({
  name: "run",
  about: "Start a program with the secrets as environment variables",
  takes: "-- <program> [arguments]",
  options: runOptions,
  examples: [
    "hirz run -- npm start",
    "hirz run --watch -e staging -- bun dev",
    "hirz run --need DB_URL,API_KEY -- ./deploy.sh",
  ],
  async run(context, args, options) {
    if (!args.length) throw usage("Name a program after `--`, like `hirz run -- npm start`.");
    return runWith(context, args, options);
  },
});

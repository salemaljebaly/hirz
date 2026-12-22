import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { contract } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { formats, type Item, print, template } from "@hirz/formats";
import { follow } from "@hirz/machine";
import { parse } from "yaml";
import { z } from "zod";
import { type Context, command } from "../command";
import { isSame, ownerOf, replaceFile, type Wanted } from "../files";
import { load } from "../load";
import { exits, Stop, usage } from "../output";
import { cacheFolder } from "../store";

const words = z.union([z.string().min(1), z.array(z.string()).min(1)]);
const Config = z.strictObject({
  server: z.url().optional(),
  every: z.number().int().min(5).default(60),
  files: z
    .array(
      z
        .strictObject({
          to: z.string().min(1),
          project: z.string().min(1),
          environment: z.string().min(1),
          path: z.string().startsWith("/").default("/"),
          mode: z
            .union([z.string().regex(/^0?[0-7]{3}$/), z.number()])
            .default("0600")
            // YAML reads 0600 as a number, by its version as octal or not. Only text is clear.
            .refine((mode) => typeof mode === "string", 'Write it with quotes, such as "0640".')
            .transform((mode) => Number.parseInt(String(mode), 8)),
          owner: z.string().optional(),
          format: z.enum(formats).optional(),
          template: z.string().optional(),
          "template-file": z.string().optional(),
          run: words.optional(),
          "run-seconds": z.number().int().min(1).max(3600).default(60),
        })
        .refine((file) => [file.format, file.template, file["template-file"]].filter(Boolean).length <= 1, {
          message: "Choose one of format, template and template-file.",
        }),
    )
    .min(1),
});
type FileConfig = z.output<typeof Config>["files"][number];
type Job = FileConfig & {
  render: (values: Record<string, string>) => string;
  wanted: Wanted;
  /** Stands on the disk from before the file changes until its program ran, so a crash between the two forgets nothing. */
  owed: string;
};

export function readJobs(file: string) {
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw usage(`${file} cannot be read: ${(error as Error).message.split("\n")[0]}`);
  }
  const found = Config.safeParse(raw);
  if (!found.success) {
    const [issue] = found.error.issues;
    throw usage(`${file}: ${issue!.path.join(".") || "the file"}: ${issue!.message}`);
  }
  const base = dirname(resolve(file));
  const jobs = found.data.files.map((one): Job => {
    const to = resolve(base, one.to);
    const source = one.template ?? (one["template-file"] && readFileSync(resolve(base, one["template-file"]), "utf8"));
    const asItems = (values: Record<string, string>): Item[] =>
      Object.keys(values)
        .sort()
        .map((name) => ({ name, value: values[name]! }));
    let render = (values: Record<string, string>) => print(asItems(values), one.format ?? "env");
    try {
      if (source !== undefined) render = template(source);
    } catch (error) {
      throw usage(`The template of ${one.to}: ${(error as Error).message}`);
    }
    return {
      ...one,
      to,
      render,
      wanted: { mode: one.mode, owner: one.owner === undefined ? undefined : ownerOf(one.owner) },
      owed: join(cacheFolder(), "agent", sha256(to).slice(0, 32)),
    };
  });
  const twice = jobs.find((job, i) => jobs.findIndex(({ to }) => to === job.to) !== i);
  if (twice) throw usage(`${twice.to} is written by two entries.`);
  return { ...found.data, jobs };
}

const placeOf = ({ project, environment, path }: FileConfig) => JSON.stringify([project, environment, path]);

export const agent = command({
  name: "agent",
  about: "Keep files with secrets up to date, and tell programs when they change",
  takes: "<config.yaml>",
  options: {
    once: { type: "boolean", about: "Write the files, run what follows, and end" },
    "offline-hours": { type: "string", about: "When the server is down at the start, use values of this age (24)" },
  },
  examples: [
    "hirz agent /etc/hirz/agent.yaml",
    "HIRZ_SIGN_IN=kubernetes HIRZ_MACHINE=<id> hirz agent agent.yaml --once",
  ],
  async run(context, [file], options) {
    if (!file) throw usage("Name the file that says what to write.");
    const hours = Number(options["offline-hours"] ?? 24);
    if (!(hours >= 0)) throw usage("Hours are a number.");
    const { out } = context;
    let config = readJobs(file);
    if (config.server && !context.options.server) Object.assign(context.options, { server: config.server });
    const secret = await context.lasting();
    const { server, call } = context;

    /** Runs the program of a file. It gets no secret and no token. */
    const tell = async (job: Job) => {
      if (!job.run) return true;
      const args = typeof job.run === "string" ? ["/bin/sh", "-c", job.run] : job.run;
      const env = Object.fromEntries(
        Object.entries(context.env).filter(([name]) => !/^HIRZ_(TOKEN|CLIENT_SECRET|ID_TOKEN|PASSWORD)$/.test(name)),
      );
      try {
        const child = Bun.spawn(args, { stdio: ["ignore", "inherit", "inherit"], env: { ...env, HIRZ_FILE: job.to } });
        const timer = setTimeout(() => child.kill("SIGKILL"), job["run-seconds"] * 1000);
        const code = await child.exited;
        clearTimeout(timer);
        if (code === 0) return true;
        out.note(`${job.to}: the program after it ended with ${code ?? child.signalCode}. It is run again.`);
      } catch {
        out.note(`${job.to}: ${args[0]} could not be started. It is tried again.`);
      }
      return false;
    };
    const values = new Map<string, Record<string, string>>();
    const changed: string[] = [];
    /** Brings every file up to date. A place that cannot be read leaves its files as they are. */
    const round = async () => {
      let failure: unknown;
      const places = new Map(config.jobs.map((job) => [placeOf(job), job]));
      for (const [key, { project, environment, path }] of places)
        try {
          const loaded = await load({ call, server, project, place: { environment, path } }, hours, secret);
          values.set(key, loaded.values);
          if (loaded.from === "cache") out.note("The server cannot be reached. Using the last values of this machine.");
        } catch (error) {
          values.delete(key);
          failure = error;
          out.problem(error);
        }
      for (const job of config.jobs) {
        const own = values.get(placeOf(job));
        try {
          if (own) {
            const content = job.render(own);
            if (!isSame(job.to, content, job.wanted)) {
              if (job.run) {
                mkdirSync(dirname(job.owed), { recursive: true, mode: 0o700 });
                writeFileSync(job.owed, job.to, { mode: 0o600 });
              }
              replaceFile(job.to, content, job.wanted);
              changed.push(job.to);
              if (!options.once) out.note(`${job.to} is new.`);
            }
          }
          if (job.run && existsSync(job.owed)) {
            if (await tell(job)) rmSync(job.owed, { force: true });
            else failure ??= new Stop(`The program after ${job.to} failed.`, "program_failed", exits.failed);
          }
        } catch (error) {
          failure = error;
          out.note(`${job.to} stays as it is.`);
          out.problem(error);
        }
      }
      return failure;
    };

    if (options.once) {
      const failure = await round();
      if (failure) throw failure;
      return out.print({ changed }, changed.map((to) => `${to} is new.`).join("\n"));
    }

    const ending = new AbortController();
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => ending.abort());
    let wake = () => {};
    let due = true;
    const now = () => {
      due = true;
      wake();
    };
    /** Listens to each project, so a change is here in a moment. Looking every so often stays for when that fails. */
    let listening = new AbortController();
    const listen = () => {
      listening.abort();
      listening = new AbortController();
      const signal = AbortSignal.any([ending.signal, listening.signal]);
      for (const project of new Set(config.jobs.map((job) => job.project)))
        void follow({
          open: (last, own) => openStream(context, project, last, own),
          happened: now,
          connected: now,
          signal,
        });
    };
    process.on("SIGHUP", () => {
      try {
        config = readJobs(file);
        values.clear();
        out.note("Read the configuration again.");
        listen();
        now();
      } catch (error) {
        out.note("The configuration stays as it was.");
        out.problem(error);
      }
    });
    listen();
    while (!ending.signal.aborted) {
      due = false;
      const failure = await round();
      await new Promise<void>((done) => {
        const timer = setTimeout(done, (failure ? Math.min(config.every, 15) : config.every) * 1000);
        wake = () => {
          clearTimeout(timer);
          done();
        };
        if (due || ending.signal.aborted) wake();
        ending.signal.addEventListener("abort", wake, { once: true });
      });
      // Several changes that come together cause one round.
      if (due && !ending.signal.aborted) await Bun.sleep(200);
    }
    out.note("The agent has ended. The files stay.");
  },
});
const openStream = ({ call }: Context, project: string, last: string | undefined, signal: AbortSignal) =>
  call(
    contract.events.stream,
    { project, query: { kinds: "secrets.changed", ...(last && { after: last }) } },
    { signal },
  );

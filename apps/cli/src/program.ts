import { constants } from "node:os";
import { copyHidden, hidden, isLoader } from "@hirz/machine";
import type { Context, Options } from "./command";
import { put, Stop } from "./output";

export const programOptions = {
  mask: { type: "boolean", about: "Hide the values in what the program prints. In a CI job this is always so" },
  "no-mask": { type: "boolean", about: "Do not hide them, also not in a CI job" },
} as const satisfies Options;
const passed = ["SIGTERM", "SIGHUP", "SIGQUIT", "SIGUSR1", "SIGUSR2", "SIGINT"] as const;

type Child = { kill: (signal: NodeJS.Signals) => void; exited: Promise<number>; signalCode: string | number | null } & {
  copied: Promise<unknown> | undefined;
};
/** Starts programs with secrets in their environment, passes signals on, and hides values in what they print. */
export class Programs {
  #told = false;
  #child: Child | undefined;
  readonly #mask: boolean;
  constructor(
    readonly context: Context,
    readonly args: string[],
    readonly options: { [K in "mask" | "no-mask" | "keep-own" | "allow-loader-names"]?: boolean | undefined },
  ) {
    this.#mask = !options["no-mask"] && (!!options.mask || !!context.env.CI);
    // A terminal sends Ctrl+C to the program as well, so it must not get it twice.
    for (const signal of passed)
      process.on(signal, () => {
        if (signal === "SIGINT" && process.stdin.isTTY) return;
        this.#child?.kill(signal);
      });
  }
  /** `other` wins over the values, and there is nothing in it to hide: the paths of files. `words` follow the arguments. */
  start(given: Record<string, string>, other: Record<string, string> = {}, words: string[] = []): Child {
    const { out, env } = this.context;
    const left: string[] = [];
    const values = Object.fromEntries(
      Object.entries(given).filter(([name]) => {
        const fine = this.options["allow-loader-names"] || !isLoader(name);
        if (!fine) left.push(name);
        return fine;
      }),
    );
    if (left.length)
      out.note(`Left out ${left.join(", ")}: these change how programs are loaded. --allow-loader-names passes them.`);
    const more = Object.fromEntries(Object.entries(other).filter(([name]) => !left.includes(name)));
    const { HIRZ_TOKEN: _, HIRZ_ID_TOKEN: __, HIRZ_CLIENT_SECRET: ___, ...own } = env;
    const all = this.options["keep-own"] ? { ...values, ...more, ...own } : { ...own, ...values, ...more };
    this.#child = this.#spawn(values, all, [...this.args, ...words]);
    return this.#child;
  }
  #spawn(values: Record<string, string>, env: Record<string, string | undefined>, args: string[]): Child {
    try {
      if (!this.#mask)
        return Object.assign(Bun.spawn(args, { stdio: ["inherit", "inherit", "inherit"], env }), {
          copied: undefined,
        });
      const { texts, shown } = hidden(values);
      if (shown.length && !this.#told)
        this.context.out.note(`Too short or too common to hide in the output: ${shown.join(", ")}.`);
      this.#told = true;
      const child = Bun.spawn(args, { stdio: ["inherit", "pipe", "pipe"], env });
      const copied = Promise.all([
        copyHidden(child.stdout, texts, (part) => put("stdout", part)),
        copyHidden(child.stderr, texts, (part) => put("stderr", part)),
      ]);
      return Object.assign(child, { copied });
    } catch {
      throw new Stop(`${args[0]} could not be started.`, "no_program", 127);
    }
  }
}
/** Waits for the end and answers with the number that a shell would. */
export async function endOf(child: Child) {
  const code = await child.exited;
  await child.copied;
  const signal = child.signalCode;
  return signal ? 128 + (constants.signals[signal as NodeJS.Signals] ?? 0) : code;
}

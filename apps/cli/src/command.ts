import { parseArgs } from "node:util";
import { environment } from "@hirz/config";
import { type Caller, client, isOpen } from "@hirz/contracts";
import { machineToken, signInFrom } from "@hirz/machine";
import { exits, type Output, Stop, usage } from "./output";
import { findLink, linkName, readConfig, savedToken } from "./store";

type Option = { type: "string" | "boolean"; short?: string; multiple?: boolean; about: string };
export type Options = Record<string, Option>;
type Values<O extends Options> = {
  [K in keyof O]?: O[K]["type"] extends "boolean" ? boolean : O[K]["multiple"] extends true ? string[] : string;
};

export type Command = {
  name: string;
  about: string;
  /** What follows the name, as shown in the help. */
  takes?: string;
  options?: Options;
  examples?: string[];
  run: (context: Context, args: string[], options: Record<string, unknown>) => Promise<number | void>;
};
export const command = <const O extends Options>(
  it: Omit<Command, "run" | "options"> & {
    options?: O;
    run: (context: Context, args: string[], options: Values<O & typeof everywhere>) => Promise<number | void>;
  },
) => it as unknown as Command;

export const everywhere = {
  json: { type: "boolean", about: "Answer with JSON" },
  reveal: { type: "boolean", about: "Show values. Without it they are covered" },
  server: { type: "string", about: "The address of the server" },
  project: { type: "string", short: "p", about: "The project" },
  environment: { type: "string", short: "e", about: "The environment" },
  path: { type: "string", about: "The folder" },
  help: { type: "boolean", short: "h", about: "Show this help" },
} as const satisfies Options;

/** Finds out where to go and as whom: options first, then the environment, then the link of the folder, then the last sign-in. */
export class Context {
  constructor(
    readonly out: Output,
    readonly options: Values<typeof everywhere>,
  ) {}
  readonly env = environment();
  readonly link = findLink();
  get server(): string {
    const url = this.options.server ?? this.env.HIRZ_URL ?? this.link?.server ?? readConfig().server;
    if (!url)
      throw new Stop("No server is chosen yet.", "no_server", exits.usage, "Run `hirz login --server https://…`.");
    if (!URL.canParse(url)) throw usage(`${url} is not an address.`);
    const { origin } = new URL(url);
    if (isOpen(url) && this.env.HIRZ_ALLOW_HTTP !== "1") {
      throw new Stop(
        `${origin} is not encrypted.`,
        "not_encrypted",
        exits.usage,
        "Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.",
      );
    }
    return origin;
  }
  #machine: (() => Promise<string>) | undefined;
  /** A folder can come from anybody. Its file may name a server, but not where the token of this machine goes. */
  #needOwnServer() {
    const own = this.options.server ?? this.env.HIRZ_URL ?? readConfig().server;
    if (own && URL.canParse(own) && new URL(own).origin === this.server) return;
    throw new Stop(
      `Only ${linkName} says that ${this.server} is the server, so your token is not sent there.`,
      "unknown_server",
      exits.usage,
      `If it is your server, set HIRZ_URL=${this.server} next to the token.`,
    );
  }
  async token(): Promise<string> {
    if (this.env.HIRZ_TOKEN || signInFrom(this.env)) this.#needOwnServer();
    if (!this.env.HIRZ_TOKEN && !this.#machine) {
      const signIn = signInFrom(this.env);
      if (signIn) this.#machine = machineToken(signIn, this.server, this.env);
    }
    if (this.#machine) return this.#machine();
    const token = this.env.HIRZ_TOKEN ?? (await savedToken(this.server));
    if (!token)
      throw new Stop(
        "You are not signed in.",
        "not_signed_in",
        exits.notSignedIn,
        "Run `hirz login`, or set HIRZ_TOKEN or HIRZ_SIGN_IN.",
      );
    return token;
  }
  /**
   * What the last values are kept under. A machine that proves itself anew
   * each time has nothing that lasts, so nothing is kept for it.
   */
  async lasting(): Promise<string | undefined> {
    if (this.env.HIRZ_TOKEN || !signInFrom(this.env)) return this.token();
    return signInFrom(this.env)?.secret;
  }
  /** Calls without a token, for signing in. */
  get open(): Caller {
    return client({ url: this.server, agent: "hirz-cli" });
  }
  get call(): Caller {
    return client({ url: this.server, agent: "hirz-cli", token: () => this.token() });
  }
  get project(): string {
    const project = this.options.project ?? this.env.HIRZ_PROJECT ?? this.link?.project;
    if (!project)
      throw new Stop(
        "No project is chosen.",
        "no_project",
        exits.usage,
        "Run `hirz link <project>` in this folder, or use --project.",
      );
    return project;
  }
  get place() {
    const own = this.options.project ?? this.env.HIRZ_PROJECT;
    const link = own && own !== this.link?.project ? undefined : this.link;
    const environment = this.options.environment ?? this.env.HIRZ_ENVIRONMENT ?? link?.environment;
    if (!environment)
      throw new Stop(
        "No environment is chosen.",
        "no_environment",
        exits.usage,
        "Use --environment, or link this folder.",
      );
    return { environment, path: this.options.path ?? this.env.HIRZ_PATH ?? link?.path ?? "/" };
  }
  /** Asks only when a person is there. A script and an agent get an error that says what is missing. */
  get interactive() {
    return !!process.stdin.isTTY && !!process.stderr.isTTY && !this.options.json && !this.env.CI;
  }
}

export function parse(it: Command, args: string[]) {
  const options = { ...everywhere, ...it.options };
  // Everything after `--` belongs to the program that is started.
  const at = args.indexOf("--");
  const [own, rest] = at < 0 ? [args, []] : [args.slice(0, at), args.slice(at + 1)];
  try {
    const { values, positionals } = parseArgs({
      args: own,
      options: options as never,
      allowPositionals: true,
      strict: true,
    });
    return {
      values: values as Values<typeof everywhere> & Record<string, unknown>,
      args: positionals as string[],
      rest,
    };
  } catch (error) {
    throw usage((error as Error).message.split("\n")[0]!.replace(/\. To specify.*$/, "."));
  }
}
export const readInput = async () => await new Response(Bun.stdin.stream()).text();

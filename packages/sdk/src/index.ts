import { ApiError, type Caller, client } from "@hirz/contracts";

export { ApiError, contract } from "@hirz/contracts";

/** `hirz types` fills this in, so a wrong name does not compile. */
// biome-ignore lint/suspicious/noEmptyInterface: other files add the names to it
export interface Secrets {}
type Name = [keyof Secrets] extends [never] ? string : keyof Secrets;
export type Token = string | ((fresh: boolean) => string | Promise<string>);

export type Options = {
  /** Where the server is. HIRZ_URL when not given. */
  url?: string;
  /** A token, or a function that gives one. `fresh` is true when the last one was refused. HIRZ_TOKEN when not given. */
  token?: Token;
  project?: string;
  environment?: string;
  path?: string;
  /** How old a value may get before it is read again. */
  refreshSeconds?: number;
  /** How long the last values are used while the server cannot be reached. */
  staleSeconds?: number;
  timeoutSeconds?: number;
};
type Listener = (names: string[]) => void;
type Held = { values: Map<string, string>; hidden: Set<string>; etag: string; readAt: number };

const setting = (name: string) => (typeof process === "undefined" ? undefined : process.env[name]);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const mayPass = (status: number) => status === 0 || status === 429 || status >= 500;

/**
 * Secrets of one environment, kept in memory and read again when they get old.
 * While the server is down the last values are used. When access is taken away
 * they are forgotten at once.
 */
export class Hirz {
  readonly #url: string;
  readonly #token: Token;
  readonly #place: { project: string; environment: string; path: string };
  readonly #refresh: number;
  readonly #stale: number;
  readonly #timeout: number;
  readonly #listeners = new Set<Listener>();
  #held?: Held;
  #next = 0;
  #reading?: Promise<Held>;
  #timer?: ReturnType<typeof setInterval>;
  /** Every other route of the API, typed. */
  readonly api: Caller;

  constructor(options: Options = {}) {
    const need = (value: string | undefined, what: string, name: string) => {
      if (value) return value;
      throw new TypeError(`Hirz needs ${what}: pass it, or set ${name}.`);
    };
    const url = new URL(need(options.url ?? setting("HIRZ_URL"), "the address of the server", "HIRZ_URL"));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !local && setting("HIRZ_ALLOW_HTTP") !== "1") {
      throw new TypeError(
        `${url.origin} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.`,
      );
    }
    this.#url = url.origin;
    const token = options.token ?? setting("HIRZ_TOKEN");
    if (!token) throw new TypeError("Hirz needs a token: pass it, or set HIRZ_TOKEN.");
    this.#token = token;
    this.#place = {
      project: need(options.project ?? setting("HIRZ_PROJECT"), "a project", "HIRZ_PROJECT"),
      environment: need(options.environment ?? setting("HIRZ_ENVIRONMENT"), "an environment", "HIRZ_ENVIRONMENT"),
      path: options.path ?? setting("HIRZ_PATH") ?? "/",
    };
    this.#refresh = (options.refreshSeconds ?? 60) * 1000;
    this.#stale = (options.staleSeconds ?? 86_400) * 1000;
    this.#timeout = (options.timeoutSeconds ?? 10) * 1000;
    this.api = client({
      url: this.#url,
      token: () => this.#bearer(false),
      agent: "hirz-sdk-typescript",
      fetch: ((input: string, init: RequestInit) => this.#send(input, init, 3)) as typeof fetch,
    });
  }

  async get(name: Name): Promise<string> {
    const { values, hidden } = await this.#fresh();
    const value = values.get(name);
    if (value !== undefined) return value;
    const { environment, path } = this.#place;
    if (hidden.has(name)) throw new ApiError(403, "not_allowed", `You may see that ${name} exists, but not its value.`);
    throw new ApiError(404, "not_found", `There is no secret ${name} in ${environment} ${path}.`);
  }
  async all(): Promise<Record<string, string>> {
    return Object.fromEntries((await this.#fresh()).values);
  }
  /** Writes in one commit. The new values are read back on the next use. */
  async set(values: Record<string, string>, message = ""): Promise<void> {
    const secrets = Object.entries(values).map(([name, value]) => ({ name, value }));
    await this.#write("POST", "secrets", { secrets, message });
  }
  async delete(names: string[], message = ""): Promise<void> {
    await this.#write("POST", "secrets/delete", { names, message });
  }
  /** Calls you with the changed names, never the values. Returns a function that stops it. */
  onChange(listener: Listener): () => void {
    this.#listeners.add(listener);
    this.#timer ??= setInterval(() => void this.#fresh().catch(() => {}), Math.max(this.#refresh, 250));
    this.#timer.unref?.();
    void this.#fresh().catch(() => {});
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) this.#stop();
    };
  }
  /** Forgets the values and stops looking for changes. */
  close() {
    this.#listeners.clear();
    this.#stop();
    this.#held = undefined;
  }
  #stop() {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** What a log or a debugger shows. */
  toString() {
    const { project, environment, path } = this.#place;
    return `Hirz(${this.#url}, ${project}, ${environment}, ${path})`;
  }
  toJSON() {
    return this.toString();
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toString();
  }

  /** Many callers at once cause one request. */
  #fresh(): Promise<Held> {
    if (this.#held && Date.now() < this.#next) return Promise.resolve(this.#held);
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }
  async #read(): Promise<Held> {
    const old = this.#held;
    const { project, environment, path } = this.#place;
    const search = new URLSearchParams({ environment, path, reveal: "true", resolve: "true", personal: "true" });
    try {
      const response = await this.#authorized(
        `${this.#url}/v1/projects/${encodeURIComponent(project)}/secrets?${search}`,
        { method: "GET", headers: old ? { "if-none-match": `"${old.etag}"` } : {} },
        // With old values at hand there is no reason to keep the caller waiting.
        old ? 1 : 3,
      );
      const readAt = Date.now();
      this.#next = readAt + this.#refresh;
      if (old && response.status === 304) {
        this.#held = { ...old, readAt };
        return this.#held;
      }
      const { items, etag } = (await response.json()) as {
        items: { name: string; value: string | null }[];
        etag: string;
      };
      const values = new Map<string, string>();
      const hidden = new Set<string>();
      for (const { name, value } of items) value === null ? hidden.add(name) : values.set(name, value);
      this.#held = { values, hidden, etag, readAt };
      if (old) {
        const names = [...new Set([...old.values.keys(), ...values.keys()])];
        const changed = names.filter((name) => old.values.get(name) !== values.get(name)).sort();
        if (changed.length) for (const listener of this.#listeners) listener(changed);
      }
      return this.#held;
    } catch (error) {
      const known = error instanceof ApiError;
      if (known && !mayPass(error.status)) this.#held = undefined;
      if (!old || !known || !mayPass(error.status) || Date.now() - old.readAt > this.#stale) throw error;
      this.#next = Date.now() + Math.min(this.#refresh, 5000);
      return old;
    }
  }
  async #write(method: string, route: string, body: object) {
    const { project, environment, path } = this.#place;
    await this.#authorized(
      `${this.#url}/v1/projects/${encodeURIComponent(project)}/${route}`,
      {
        method,
        // The same key on every try: a write that arrived twice happens once.
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ environment, path, ...body }),
      },
      3,
    );
    this.#next = 0;
  }
  #bearer(fresh: boolean) {
    return typeof this.#token === "string" ? this.#token : this.#token(fresh);
  }
  async #authorized(url: string, init: RequestInit & { headers: Record<string, string> }, tries: number) {
    for (let again = false; ; again = true) {
      const headers = {
        ...init.headers,
        accept: "application/json",
        "user-agent": "hirz-sdk-typescript",
        authorization: `Bearer ${await this.#bearer(again)}`,
      };
      const response = await this.#send(url, { ...init, headers }, tries);
      if (response.ok || response.status === 304) return response;
      if (response.status === 401 && !again && typeof this.#token === "function") continue;
      const { error } = ((await response.json().catch(() => null)) ?? {}) as {
        error?: { code: "failed"; message: string; details?: Record<string, unknown>; requestId?: string };
      };
      throw new ApiError(
        response.status,
        error?.code ?? "failed",
        error?.message ?? `The server answered ${response.status}.`,
        error?.details,
        error?.requestId,
      );
    }
  }
  /** Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds. */
  async #send(url: string, init: RequestInit, tries: number): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeout),
      }).catch(() => null);
      if (response && ![429, 502, 503, 504].includes(response.status)) return response;
      if (attempt >= tries) {
        if (response) return response;
        throw new ApiError(0, "unreachable", "The server cannot be reached.");
      }
      const asked = Number(response?.headers.get("retry-after")) * 1000;
      await wait(asked ? Math.min(asked, 5000) : 200 * 2 ** (attempt - 1) * (0.5 + Math.random()));
    }
  }
}

import { setDefaultTimeout } from "bun:test";
import { readSettings } from "@hirz/config";
import type { Answer, BodyInput, Params, QueryInput, Route } from "@hirz/contracts";
import { newKey } from "@hirz/crypto";
import { testDatabase } from "@hirz/db/testing";
import type { Fetch } from "@hirz/providers";
import { createApi } from "../../apps/api/src/app";
import type { Mail } from "../../apps/api/src/core/mail";
import { listen } from "../../apps/api/src/listen";
import { migrate, start } from "../../apps/api/src/services";
import { collector, keep, plant, spill } from "./canaries";

// Whoever uses this makes a database and starts a server, which takes seconds on a machine that does much at once.
// How fast the server answers is measured in performance-budget.test.ts, and not here.
setDefaultTimeout(30_000);

const origin_ = "http://localhost:3000";
type Input<R extends Route> = Partial<Params<R>> & {
  query?: QueryInput<R>;
  body?: BodyInput<R>;
  headers?: Record<string, string>;
};

export class Failed extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, any> = {},
  ) {
    super(`${status} ${code}: ${message}`);
  }
}

/** One person or program that talks to the API over HTTP. */
export class Client {
  cookies = new Map<string, string>();
  token?: string;
  /** The test server stands behind one proxy, so each client can have its own address. */
  address = `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250)).join(".")}`;
  constructor(
    readonly url: string,
    readonly origin = origin_,
    /** For a server whose certificate comes from an authority of the test. */
    readonly ca?: string,
  ) {}

  async fetch(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const response = await fetch(this.url + path, {
      method: init.method ?? "GET",
      redirect: "manual",
      ...(this.ca && { tls: { ca: this.ca } }),
      headers: {
        origin: this.origin,
        "user-agent": "test",
        "x-forwarded-for": this.address,
        ...(this.cookies.size && {
          cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        }),
        ...(this.token && { authorization: `Bearer ${this.token}` }),
        ...(init.body !== undefined && { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      if (/max-age=0/i.test(line)) this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  async call<R extends Route>(route: R, input: Input<R> = {} as Input<R>): Promise<Answer<R>> {
    const { query, body, headers, ...params } = input as {
      query?: Record<string, unknown>;
      body?: unknown;
      headers?: Record<string, string>;
    } & Record<string, string>;
    const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent((params as Record<string, string>)[name]!),
    );
    const search = new URLSearchParams(
      Object.entries(query ?? {})
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    );
    const response = await this.fetch(path + (search.size ? `?${search}` : ""), {
      method: route.method,
      body: route.body ? keep(route.body, body ?? {}) : undefined,
      headers,
    });
    const answer = await response.json();
    if (!response.ok) {
      spill([JSON.stringify(answer)]);
      throw new Failed(response.status, answer.error.code, answer.error.message, answer.error.details);
    }
    return keep(route.response, answer);
  }

  async signUp(
    name: string,
    email = `${name.toLowerCase().replace(/[^a-z0-9]/g, "") || "someone"}-${crypto.randomUUID().slice(0, 8)}@example.com`,
    password = plant("a long enough password"),
    headers: Record<string, string> = {},
  ) {
    const response = await this.fetch("/api/auth/sign-up/email", {
      method: "POST",
      body: { name, email, password },
      headers,
    });
    if (!response.ok) throw new Error(`Sign-up failed: ${response.status} ${await response.text()}`);
    const { user } = await response.json();
    return { id: user.id as string, email, password, name };
  }
  signIn(email: string, password: string) {
    return this.fetch("/api/auth/sign-in/email", { method: "POST", body: { email, password } });
  }
}

/** The whole server on a new database, answering on a real port. */
export async function testServer(settings: Record<string, string> = {}, options: { send?: Fetch } = {}) {
  const database = await testDatabase();
  const rootKey = settings.HIRZ_ROOT_KEY ?? newKey().toString("hex");
  const config = readSettings({
    DATABASE_URL: database.url,
    HIRZ_ROOT_KEY: rootKey,
    HIRZ_SESSION_SECRET: newKey().toString("hex"),
    LOG_LEVEL: "debug",
    HIRZ_URL: origin_,
    HIRZ_TRUSTED_PROXIES: "1",
    OTEL_EXPORTER_OTLP_ENDPOINT: collector().url,
    ...settings,
  });
  for (const value of [rootKey, config.HIRZ_SESSION_SECRET]) plant(value);
  await migrate(config);
  const mails: Mail[] = [];
  const logs: string[] = [];
  const services = await start(config, {
    ...options,
    mail: async (mail) => void mails.push(mail),
    log: (line) => {
      logs.push(line);
      if (line.includes('"level":"error"')) console.error(line.slice(0, 1500));
    },
  });
  const api = createApi(services);
  const server = listen(services, api.http, 0);
  const url = `http://localhost:${server.port}`;
  return {
    url,
    database,
    services,
    api,
    mails,
    logs,
    rootKey,
    config,
    client: () => new Client(url, config.HIRZ_URL),
    async stop() {
      await server.stop(true);
      const metrics = services.telemetry.metrics();
      await services.stop();
      await database.drop();
      spill([...logs, metrics, ...collector().bodies]);
    },
  };
}
export type TestServer = Awaited<ReturnType<typeof testServer>>;

/** A person who signed up and owns a new organisation. */
export async function owner(server: TestServer, name = "Owner") {
  const { contract } = await import("@hirz/contracts");
  const client = server.client();
  const person = await client.signUp(name);
  const organization = await client.call(contract.organizations.create, {
    body: { name: `${name} Ltd` },
  });
  return Object.assign(client, { person, organization });
}

/** Adds a new person to the organisation of `host` through an invitation. */
export async function join(server: TestServer, host: Client, name: string, role = "member") {
  const { contract } = await import("@hirz/contracts");
  const client = server.client();
  const person = await client.signUp(name);
  const { link } = await host.call(contract.organizations.invite, {
    body: { email: person.email, role },
  });
  await client.call(contract.organizations.acceptInvitation, {
    body: { token: link.split("#")[1]! },
  });
  return Object.assign(client, { person });
}

export const refused = async (work: Promise<unknown>): Promise<Failed> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof Failed) return error;
    throw error;
  }
  throw new Error("It was allowed.");
};

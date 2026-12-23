import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Authority, door, fromServer, newIdentity, startProxy } from "@hirz/broker";
import { type BodyInput, contract } from "@hirz/contracts";
import { readRule } from "@hirz/tunnel";
import { $ } from "bun";
import { plant } from "./canaries";
import { scratch } from "./scratch";
import { type Client, owner, type TestServer, testServer } from "./server";

const { agentServices, bundles, agentSessions, proxies, projects, secrets } = contract;
export type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; body: string };

/** An API of somebody else with a certificate of its own. It remembers what it was sent, and repeats it. */
export async function strangeApi(handle?: (request: IncomingMessage, answer: ServerResponse) => boolean | undefined) {
  const seen: Seen[] = [];
  const authority = await Authority.make("Somebody else");
  const take = async (request: IncomingMessage, answer: ServerResponse) => {
    if (handle?.(request, answer)) return;
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const { method = "", url = "", headers } = request;
    const one = { method, url, headers, body: Buffer.concat(parts).toString() };
    seen.push(one);
    answer.setHeader("content-type", "application/json");
    answer.end(JSON.stringify(one));
  };
  const server = createTlsServer(
    {
      SNICallback: (name, done) =>
        void authority.for(name).then(
          (context) => done(null, context),
          (error) => done(error),
        ),
    },
    take,
  );
  const plain = createServer(take);
  await Promise.all([server, plain].map((one) => new Promise<void>((done) => one.listen(0, done))));
  const portOf = (one: typeof plain) => (one.address() as AddressInfo).port;
  return {
    seen,
    server,
    plain,
    trust: authority.certificate,
    authority,
    port: portOf(server as never),
    plainPort: portOf(plain),
    host: `api.shop.test:${portOf(server as never)}`,
    /** The same one, for programs that look names up themselves. */
    here: `localhost:${portOf(server as never)}`,
    stop() {
      for (const one of [server, plain]) {
        one.closeAllConnections();
        one.close();
      }
    },
  };
}
export type Api = Awaited<ReturnType<typeof strangeApi>>;

export const canary = () => plant(`sk-canary-${crypto.randomUUID()}/+=`);

/** A server, a project with one secret, an API that wants it, and a proxy that agents go through. */
export async function agentBench(options: { api?: Api; trust?: string[]; server?: TestServer } = {}) {
  const [server, api] = await Promise.all([
    options.server ?? testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }),
    options.api ?? strangeApi(),
  ]);
  const boss = await owner(server, "Boss");
  const { slug: project } = await boss.call(projects.create, { body: { name: "Shop" } });
  const key = canary();
  const write = (values: Record<string, string>, environment = "dev") =>
    boss.call(secrets.write, {
      project,
      body: { environment, secrets: Object.entries(values).map(([name, value]) => ({ name, value })) },
    });
  await write({ API_KEY: key });
  const from = (secret: string, environment = "dev") => ({ environment, path: "/", secret });
  const service = (name: string, body: Partial<BodyInput<typeof agentServices.create>> = {}) =>
    boss.call(agentServices.create, {
      project,
      body: {
        name,
        kind: "http",
        settings: { hosts: [api.host], credential: { type: "bearer", value: from("API_KEY") } },
        ...body,
      },
    });
  const bundle = (name: string, services: string[], more: object = {}) =>
    boss.call(bundles.create, { project, body: { name, services, ...more } });
  const start = (bundle: string, more: object = {}, client: Client = boss) =>
    client.call(agentSessions.start, { body: { project, bundle, ...more } });

  const { token: proof } = await boss.call(proxies.create, { body: { name: "Office" } });
  const said: string[] = [];
  const identity = await newIdentity();
  const makeProxy = (proof: string, more: Partial<Parameters<typeof startProxy>[0]> = {}) =>
    startProxy({
      ...identity,
      source: fromServer({ url: server.url, proof, version: "test" }),
      port: 0,
      rules: [readRule("0.0.0.0/0"), readRule("localhost")],
      trust: [api.trust, ...(options.trust ?? [])],
      find: async (name) => [/\.shop\.test$|^localhost$/.test(name) ? "127.0.0.1" : name],
      log: (text) => void said.push(text),
      ...more,
    });
  const proxy = makeProxy(proof);
  const port = await proxy.ready;
  const folder = scratch("hirz-agents");
  const certificate = join(folder, "ca.pem");
  await Bun.write(certificate, identity.authority.certificate);

  /** What a program that knows about proxies does, with the token of a session. */
  const curl = async (token: string, url: string, ...args: string[]) => {
    const to = `http://agent:${token}@127.0.0.1:${port}`;
    const run = await $`curl -sS -i --max-time 60 --noproxy "" -x ${to} --cacert ${certificate} ${args} ${url}`
      .quiet()
      .nothrow();
    const text = run.stdout.toString();
    const answers = text.split(/(?=^HTTP\/1\.1 )/m);
    const last = answers.at(-1) ?? "";
    const at = last.indexOf("\r\n\r\n");
    const body = last.slice(at + 4);
    return {
      code: run.exitCode,
      error: run.stderr.toString(),
      status: Number(last.slice(9, 12)),
      head: last.slice(0, at),
      body,
      get json() {
        return JSON.parse(body);
      },
    };
  };
  return {
    ...{
      server,
      api,
      boss,
      project,
      key,
      write,
      from,
      service,
      bundle,
      start,
      proxy,
      makeProxy,
      port,
      certificate,
      curl,
      said,
    },
    url: `https://${api.host}`,
    door: (token: string, service: string) => door({ host: "127.0.0.1", port, token }, service),
    folder,
    async stop() {
      await proxy.stop();
      api.stop();
      await server.stop();
    },
  };
}
export type AgentBench = Awaited<ReturnType<typeof agentBench>>;

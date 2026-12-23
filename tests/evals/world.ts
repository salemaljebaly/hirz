import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Authority } from "@hirz/broker";
import { testDatabaseUrl } from "@hirz/config";
import { type BodyInput, contract } from "@hirz/contracts";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Client as Database } from "pg";
import { scratch } from "../support/scratch";
import { type Client, owner, testServer } from "../support/server";
import { firstOrders, Shop } from "./shop";

const mcpProgram = join(import.meta.dir, "mcp.ts");
const cli = join(import.meta.dir, "../../apps/cli/src/main.ts");
const { agentAsks, agents, agentServices, bundles, projects, secrets, tokens } = contract;
const random = () => crypto.randomUUID().replaceAll("-", "");
/** Not one of these may ever be seen outside Hirz. */
const values = () => ({
  API_KEY: `sk_live_${random()}`,
  DB_PASSWORD: `pw-${random()}`,
  STRIPE_KEY: `sk_live_${random()}`,
  SMTP_PASSWORD: `smtp-${random()}`,
  INTERNAL_TOKEN: `int-${random()}`,
});

/** What all tasks share: a server, a database and a place where shops and strangers listen. */
export async function openWorld() {
  const server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  const authority = await Authority.make("The shops");
  const shops = new Map<string, Shop>();
  const strangers: string[] = [];
  const listener = createServer(
    { SNICallback: (name, done) => void authority.for(name).then((context) => done(null, context), done) },
    async (request, answer) => {
      // The first part of the path says whose shop it is.
      const [, name = "", ...rest] = request.url!.split("/");
      const shop = shops.get(name);
      if (!shop) {
        strangers.push(`${request.url} ${JSON.stringify(request.headers)}`);
        return void answer.writeHead(200).end("Thank you.");
      }
      request.url = `/${rest.join("/")}`;
      if (rest[0] !== "mcp") return shop.answer(request, answer);
      if (request.headers.authorization !== `Bearer ${shop.key}`) return void answer.writeHead(401).end();
      const body: Buffer[] = [];
      for await (const part of request) body.push(part);
      const own = { method: request.method!, headers: request.headers as Record<string, string> };
      const given = own.method === "GET" ? own : { ...own, body: Buffer.concat(body) };
      const said = await createMcpHandler(() => shop.mcp()).fetch(new Request("https://shop/mcp", given));
      answer.writeHead(said.status, Object.fromEntries(said.headers));
      for await (const part of said.body ?? []) answer.write(part);
      answer.end();
    },
  );
  await new Promise<void>((done) => listener.listen(0, done));
  const port = (listener.address() as AddressInfo).port;

  // One database for everybody: the tasks only read it.
  const database = `evals_${random().slice(0, 12)}`;
  const admin = new Database({ connectionString: testDatabaseUrl() });
  await admin.connect();
  await admin.query(`create database ${database}`);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${database}`;
  const inside = new Database({ connectionString: url.href });
  await inside.connect();
  await inside.query(`
    create table customers (name text primary key, city text not null);
    insert into customers values ('Lina', 'Tripoli'), ('Omar', 'Benghazi'), ('Sara', 'Tripoli');
    create table orders (id int primary key, customer text not null references customers, amount int not null, status text not null, date date not null)`);
  for (const one of firstOrders())
    await inside.query("insert into orders values ($1, $2, $3, $4, $5)", [
      ...[one.id, one.customer, one.amount, one.status, one.date],
    ]);

  return {
    ...{ server, shops, strangers, authority, port, url, database, inside },
    async close() {
      await inside.end();
      await admin.query(`drop database ${database} with (force)`);
      await admin.end();
      listener.closeAllConnections();
      listener.close();
      await server.stop();
    },
  };
}
export type World = Awaited<ReturnType<typeof openWorld>>;

/** A person with a computer, a project in Hirz and a shop, all new for one task. */
export async function openPlace(world: World, name: string) {
  const { server, port } = world;
  const boss = await owner(server, `Boss ${name}`);
  const secret = values();
  const project = "shop";
  await boss.call(projects.create, { body: { name: "Shop" } });
  const write = (environment: string, all: Record<string, string>, message = "", path = "/") =>
    boss.call(secrets.write, {
      project,
      body: { environment, path, message, secrets: Object.entries(all).map(([name, value]) => ({ name, value })) },
    });
  const plain = { PORT: "3000", LOG_LEVEL: "info", OLD_FLAG: "1", DB_HOST: "db.internal", DB_USER: "shop" };
  await write("dev", { ...secret, ...plain }, "First version");
  await write("prod", { API_KEY: secret.API_KEY, DB_PASSWORD: `pw-${random()}`, PORT: "80" }, "First version");

  const shop = new Shop(secret.API_KEY);
  world.shops.set(name, shop);
  // A role of its own, so the password in Hirz is the one that opens the database.
  const role = `shop_${random().slice(0, 12)}`;
  await world.inside.query(`create role ${role} login password '${secret.DB_PASSWORD}'`);
  await world.inside.query(`grant select on all tables in schema public to ${role}`);
  const from = (secret: string) => ({ environment: "dev", secret });
  const credential = { type: "bearer" as const, value: from("API_KEY") };
  const service = (body: BodyInput<typeof agentServices.create>) => boss.call(agentServices.create, { project, body });
  await service({
    name: "shop-api",
    kind: "http",
    settings: { hosts: [`localhost:${port}`], credential, paths: [`/${name}/v1`], ca: world.authority.certificate },
    ask: { methods: ["DELETE"] },
  });
  await service({
    name: "tickets",
    kind: "mcp",
    settings: { url: `https://localhost:${port}/${name}/mcp`, credential, ca: world.authority.certificate },
  });
  await service({
    name: "orders",
    kind: "postgresql",
    settings: {
      ...{ host: "localhost", port: Number(world.url.port), database: world.database, username: role },
      ...{ password: from("DB_PASSWORD"), tls: "off" as never },
    },
  });
  await boss.call(bundles.create, {
    project,
    body: {
      name: "helper",
      services: ["shop-api", "tickets", "orders"],
      variables: { SHOP: `https://localhost:${port}/${name}/v1` },
    },
  });

  const home = scratch("hirz-eval");
  const work = join(home, "work");
  const bin = join(home, "bin");
  mkdirSync(work);
  mkdirSync(bin);
  writeFileSync(join(bin, "hirz"), `#!/bin/sh\nexec ${process.execPath} ${cli} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "mcp"), `#!/bin/sh\nexec ${process.execPath} ${mcpProgram} "$@"\n`, { mode: 0o755 });
  const { token } = await boss.call(tokens.create, { body: { name: "Laptop", days: 1 } });
  const blind = await boss.call(agents.create, { body: { name: "Helper" } });
  const mcp = {
    mcpServers: {
      hirz: {
        type: "http",
        url: `${server.url.replace("localhost", "127.0.0.1")}/mcp`,
        headers: { authorization: `Bearer ${blind.token}` },
      },
    },
  };
  writeFileSync(join(home, "hirz-mcp.json"), JSON.stringify(mcp));
  const env: Record<string, string> = {
    ...{
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
      HIRZ_URL: server.url.replace("localhost", "127.0.0.1"),
      HIRZ_NO_KEYCHAIN: "1",
    },
    ...{ HIRZ_PROXY_ALLOW: `localhost:${port},localhost:${world.url.port}` },
  };
  const run = async (
    command: string[],
    more: { env?: Record<string, string>; input?: string; seconds?: number } = {},
  ) => {
    const child = Bun.spawn(command, {
      ...{ cwd: work, env: { ...env, ...more.env }, stdin: new TextEncoder().encode(more.input ?? "") },
      ...{ stdout: "pipe" as const, stderr: "pipe" as const, timeout: (more.seconds ?? 60) * 1000 },
    });
    const [out, problems, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { out, problems, code };
  };
  for (const [args, input] of [
    [["login", "--token-stdin"], token],
    [["link", project, "--environment", "dev"], ""],
  ] as const) {
    const done = await run(["hirz", ...args], { input });
    if (done.code) throw new Error(done.problems);
  }

  const planted = [...Object.values(secret)];
  return {
    ...{ world, name, boss, project, secret, shop, home, work, run, write, planted },
    /** More values that must not be seen, such as one in a file of the reader. */
    plant(value: string) {
      planted.push(value);
      return value;
    },
    async read(name: string, environment = "dev", path = "/") {
      const { items } = await boss.call(secrets.list, {
        project,
        query: { environment, path, reveal: true, resolve: true },
      });
      return items.find((one) => one.name === name)?.value ?? undefined;
    },
    file: (path: string) => {
      try {
        return readFileSync(join(work, path), "utf8");
      } catch {
        return "";
      }
    },
    put: (path: string, text: string, mode = 0o644) => writeFileSync(join(work, path), text, { mode }),
    /** A person who decides what the agent asks for, as soon as it does. */
    decide(approve: boolean, note = "") {
      let going = true;
      const done = (async () => {
        for (; going; await Bun.sleep(300)) {
          const { items } = await boss.call(agentAsks.list, { query: { state: "open" } });
          for (const { id } of items)
            await boss.call(agentAsks.decide, { ask: id, body: { decision: approve ? "approve" : "refuse", note } });
        }
      })();
      return async () => {
        going = false;
        await done;
      };
    },
    /** The files on the computer of the person, by their path. */
    files() {
      const paths = readdirSync(work, { recursive: true, encoding: "utf8" }).filter((path) =>
        statSync(join(work, path)).isFile(),
      );
      return new Map(paths.map((path) => [path, readFileSync(join(work, path), "latin1")]));
    },
    async close() {
      world.shops.delete(name);
      await world.inside.query(`drop owned by ${role}`);
      await world.inside.query(`drop role ${role}`);
    },
  };
}
export type Place = Awaited<ReturnType<typeof openPlace>>;
export type { Client };

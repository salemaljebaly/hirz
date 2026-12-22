import { contract, type SyncKind } from "@hirz/contracts";
import type { Fetch } from "@hirz/providers";
import type { sql } from "drizzle-orm";
import { runSync } from "../../apps/api/src/modules/syncs/engine";
import { owner, testServer } from "./server";
import type { StandIn } from "./services/stand-in";

export type Trouble = "none" | "limited" | "denied" | "down" | "lost";
/** The way to the stand-ins, with a switch for what goes wrong on it. */
export class Road {
  trouble: Trouble = "none";
  writes: { host: string; method: string; path: string }[] = [];
  routes: StandIn["routes"] = {};
  isWrite: NonNullable<StandIn["isWrite"]> = (request) => request.method !== "GET";
  use(stand: Pick<StandIn, "routes" | "isWrite">) {
    Object.assign(this.routes, stand.routes);
    this.isWrite = stand.isWrite ?? ((request) => request.method !== "GET");
    this.trouble = "none";
    this.writes = [];
  }
  send: Fetch = async (input, init) => {
    const request = new Request(input as string, init);
    const url = new URL(request.url);
    const route = this.routes[url.host];
    if (!route) return fetch(input as string, init);
    if (this.trouble === "limited") return new Response("slow down", { status: 429, headers: { "retry-after": "77" } });
    if (this.trouble === "denied") return Response.json({ message: "Bad credentials" }, { status: 401 });
    if (this.trouble === "down") throw Object.assign(new Error("no"), { code: "ConnectionRefused" });
    const write = this.isWrite(request, await request.clone().text());
    if (write) this.writes.push({ host: url.host, method: request.method, path: url.pathname });
    const answer = await route(request);
    if (write && answer.ok && this.trouble === "lost") {
      this.trouble = "none";
      throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
    }
    return answer;
  };
}

/** A server, somebody who owns an organisation, and short ways to say what every sync test says. */
export async function syncBench() {
  const road = new Road();
  const server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: road.send });
  const boss = await owner(server, "Boss");
  const { slug: project } = await boss.call(contract.projects.create, { body: { name: "Shop" } });
  let count = 0;
  return {
    road,
    server,
    boss,
    project,
    async connect(stand: Pick<StandIn, "connection">) {
      const [kind, settings] = stand.connection;
      return boss.call(contract.connections.create, { body: { kind, name: `${kind} ${++count}`, settings } });
    },
    /** A folder of its own with these secrets. */
    async folder(values: Record<string, string>) {
      const path = `/f${++count}`;
      await this.put(path, values);
      return path;
    },
    put: (path: string, values: Record<string, string>) =>
      boss.call(contract.secrets.write, {
        project,
        body: {
          environment: "dev",
          path,
          secrets: Object.entries(values).map(([name, value]) => ({ name, value })),
        },
      }),
    remove: (path: string, names: string[]) =>
      boss.call(contract.secrets.delete, { project, body: { environment: "dev", path, names } }),
    async prepare(kind: SyncKind, stand: Pick<StandIn, "connection" | "target">, path: string, more: object = {}) {
      const connection = await this.connect(stand);
      const body = { name: `${kind} ${++count}`, kind, connection: connection.id, environment: "dev", path };
      return boss.call(contract.syncs.create, { project, body: { ...body, target: stand.target, ...more } });
    },
    plan: (sync: string) => boss.call(contract.syncs.plan, { project, sync }),
    get: (sync: string) => boss.call(contract.syncs.get, { project, sync }),
    async run(sync: string, check = true) {
      await runSync(server.services, { id: sync, check });
      return this.get(sync);
    },
    async start(sync: string) {
      const { id } = await this.plan(sync);
      await boss.call(contract.syncs.start, { project, sync, body: { plan: id } });
      return this.run(sync);
    },
    execute: (text: ReturnType<typeof sql>) => server.database.system.execute(text),
  };
}
export type SyncBench = Awaited<ReturnType<typeof syncBench>>;

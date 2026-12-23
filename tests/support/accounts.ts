import { contract, type Frame } from "@hirz/contracts";
import { joinSession, sessionDoor } from "@hirz/tunnel";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { ask, customerBench } from "./customer";
import { type Client, join } from "./server";

const { accounts, accountSessions, accountTemplates, folders, projects, rotations, secrets } = contract;

/** What tests do with accounts, in one folder of a project. */
export function accountRoom(
  { boss, project, server }: Pick<Awaited<ReturnType<typeof customerBench>>, "boss" | "project" | "server">,
  path: string,
) {
  const doors: { close(): void }[] = [];
  /** What people were told when a connection ended. */
  const told: string[] = [];
  return {
    told,
    source: (secret: string) => ({ environment: "dev", path, secret }),
    values: async () =>
      Object.fromEntries(
        (await boss.call(secrets.list, { project, query: { environment: "dev", path, reveal: "true" } })).items.map(
          ({ name, value }) => [name, value ?? ""],
        ),
      ),
    close() {
      for (const door of doors) door.close();
    },
    write: (values: Record<string, string>) =>
      boss.call(secrets.write, {
        project,
        body: {
          environment: "dev",
          path,
          secrets: Object.entries(values).map(([name, value]) => ({ name, value })),
        },
      }),
    template: (body: object) =>
      boss.call(accountTemplates.create, { project, body: { name: crypto.randomUUID().slice(0, 8), ...body } }),
    add: (name: string, kind: string, settings: object, more: object = {}) =>
      boss.call(accounts.create, {
        project,
        body: { name, kind: kind as never, environment: "dev", path, settings: settings as never, ...more },
      }),
    start: (account: string, who: Pick<Client, "call"> = boss, body: object = {}) =>
      who.call(accountSessions.start, { project, account, body }),
    get: (session: string) => boss.call(accountSessions.get, { project, session }),
    /** An address on this machine that leads through the session. */
    async door(token: string) {
      const door = await sessionDoor({ url: server.url, token }, (problem) => void told.push(problem));
      doors.push(door);
      return { host: "127.0.0.1", port: door.port, user: "anybody", database: "whatever" };
    },
    join: (token: string, way: "terminal" | "statements" | "program" | "screen") =>
      joinSession({
        ...{ url: server.url, token, way },
        size: way === "screen" ? { width: 1024, height: 768 } : { columns: 120, rows: 40 },
      }),
    /** The whole recording, when nothing is added to it any more. */
    async recording(session: string) {
      const frames: Frame[] = [];
      for (let after = 0; ; ) {
        const part = await boss.call(accountSessions.recording, { project, session, query: { after } });
        frames.push(...part.frames);
        if (part.over) break;
        if (part.last === after) await Bun.sleep(300);
        after = part.last;
      }
      return {
        frames,
        said: (kind: Frame["kind"], stream?: number) =>
          Buffer.concat(
            frames
              .filter((frame) => frame.kind === kind && (stream === undefined || frame.stream === stream))
              .map(({ data }) => Buffer.from(data, "base64")),
          ),
      };
    },
  };
}

/**
 * An owner with a project, a database of a customer whose password a rotation
 * makes, and `nour`, who may start sessions and see nothing else.
 */
export async function accountBench() {
  const bench = await customerBench();
  const { boss, project, shop, connection, server } = bench;
  const role = `ops_${crypto.randomUUID().slice(0, 8)}`;
  await ask(shop.url, `create role ${role} login password 'typed-by-hand'`, `grant all on orders to ${role}`);
  await boss.call(folders.create, { project, body: { environment: "dev", path: "/db" } });
  const { id: rotation } = await boss.call(rotations.create, {
    project,
    body: {
      ...{ name: "Shop", kind: "postgres-credentials", connection: connection.id, environment: "dev", path: "/db" },
      settings: { accounts: [role] },
    },
  });
  await runRotation(server.services, { id: rotation });
  const nour = await join(server, boss, "Nour");
  await boss.call(projects.grant, {
    project,
    body: {
      principal: { kind: "user", id: nour.person.id },
      rules: [
        { effect: "allow", actions: ["project.read"] },
        { effect: "allow", actions: ["sessions.start"], environments: ["dev"], paths: ["/db"] },
      ],
    },
  });
  const room = accountRoom(bench, "/db");
  const source = room.source;
  const database = {
    ...{ host: shop.host, port: shop.port, database: shop.database, tls: "off" },
    ...{ username: source("POSTGRES_USER"), password: source("POSTGRES_PASSWORD") },
  };
  return {
    ...bench,
    ...room,
    ...{ nour, role, rotation, database },
    start: (account: string, who: Pick<typeof nour, "call"> = nour, body: object = {}) =>
      room.start(account, who, body),
    /** The password as it is now. */
    password: async () => (await room.values()).POSTGRES_PASSWORD!,
    async stop() {
      room.close();
      await ask(shop.url, `drop owned by ${role}`, `drop role ${role}`);
      await bench.stop();
    },
  };
}
export type AccountBench = Awaited<ReturnType<typeof accountBench>>;

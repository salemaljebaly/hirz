import { afterAll, beforeAll, expect } from "bun:test";
import { type AccountKind, contract } from "@hirz/contracts";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { accountRoom } from "../support/accounts";
import { until } from "../support/cli";
import { owner, refused, type TestServer, testServer } from "../support/server";
import { docker } from "./containers";
import { databases } from "./databases";
import { as, type Fields, host, password, port, real, running, type Story, sql } from "./story";

/**
 * Sessions with real servers: a program of one's own and the editor connect
 * without the credential, everything is recorded, an end cuts them off, and
 * the password they used opens nothing afterwards.
 */
type Told = {
  story: Story;
  /** The accounts that take turns may read what the story asks for. */
  grants(connection: any): Promise<unknown>;
  /** The settings of the account, from those of the connection. */
  settings(connection: any): object;
  /** What the editor sends, and what has to be in the answer. */
  asks: string;
  says: string;
  /** Something that the template refuses, and what a table would lose by it. */
  never: { rule: string; command: string };
  /** For a rotation that wants something else than the story. */
  turns?: Record<string, unknown>;
  /** What a program of one's own has to know about the door, if it is not the usual. */
  near?: { may: Fields; settings(port: number): object };
  /** Nothing but the browser leads there. */
  browser?: true;
};
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
beforeAll(async () => {
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  boss = await owner(server, "Boss");
  project = (await boss.call(contract.projects.create, { body: { name: "Shop" } })).slug;
}, 60_000);
afterAll(() => server?.stop(), 60_000);

const { rotations, folders, connections, accountSessions } = contract;
const works = (work: () => Promise<unknown>) =>
  work().then(
    () => true,
    () => false,
  );

async function session(kind: AccountKind, { story, grants, settings, asks, says, never, turns, near, browser }: Told) {
  const there = await story.start();
  await story.prepare?.(there);
  await grants(there);
  const path = `/${kind}`;
  const room = accountRoom({ boss, project, server }, path);
  try {
    const connection = await boss.call(connections.create, {
      body: { kind: story.connection, name: kind, settings: there },
    });
    await boss.call(folders.create, { project, body: { environment: "dev", path } });
    const { id: rotation, names } = await boss.call(rotations.create, {
      project,
      body: {
        ...{ name: kind, kind: story.rotation!.kind, connection: connection.id, environment: "dev", path },
        settings: turns ?? story.rotation!.settings,
      },
    });
    const turn = () => runRotation(server.services, { id: rotation });
    await turn();
    const login = async (): Promise<Fields> => {
      const values = await room.values();
      return { username: values[names.username!]!, password: values[names.password!]! };
    };
    const used = await login();
    expect(await works(() => story.may(used, there))).toBe(true);

    const { id: template } = await room.template({ change: "after", never: [never.rule] });
    const made = await room.add(
      `${kind}-1`,
      kind,
      { ...settings(there), username: room.source(names.username!), password: room.source(names.password!) },
      { template },
    );
    expect(made).toMatchObject({ health: "works", changes: "rotation" });
    const { session, token } = await room.start(`${kind}-1`);

    // The page itself.
    const editor = await room.join(token, "statements");
    const answers: Record<string, any>[] = [];
    editor.hear((said) => void answers.push(said));
    const run = async (text: string) => {
      const number = answers.length + 1;
      editor.say({ run: number, text });
      return until(() => answers.find((one) => one.run === number), 30);
    };
    const answer = await run(asks);
    expect(JSON.stringify(answer)).toContain(says);
    expect((await run(never.command)).error).toContain("not allowed");
    const wrong = await run("this is no command");
    expect(kind === "ssh" ? wrong.code : wrong.error).toEqual(kind === "ssh" ? 127 : expect.any(String));
    expect(JSON.stringify(await run(asks))).toContain(says);

    // A program of one's own. The names it signs in with mean nothing.
    let program: (() => Promise<unknown>) | undefined;
    if (browser) expect(await room.join(token, "program").then(({ over }) => over)).toContain("browser only");
    else {
      const { host, port } = await room.door(token);
      const at = { ...there, host, port, tls: "off", url: `http://${host}:${port}`, ...near?.settings(port) };
      program = () => story.may(near?.may ?? { username: "anybody", password: "anything" }, at);
      await program();
    }

    const from = performance.now();
    await boss.call(accountSessions.end, { project, session: session.id });
    expect(await editor.over).toStartWith("ended:");
    expect(performance.now() - from).toBeLessThan(2000);
    if (program) expect(await works(program)).toBe(false);

    const { said, frames } = await room.recording(session.id);
    const typed = said("command").toString();
    expect(typed).toContain(asks);
    expect(typed).toContain(never.command);
    expect(said("answer").toString()).toContain(says);
    expect(new Set(frames.map(({ stream }) => stream)).size).toBeGreaterThan(browser ? 0 : 1);
    for (const { data } of frames) expect(Buffer.from(data, "base64").toString()).not.toContain(used.password!);

    await turn();
    await dueSessions(server.services);
    expect(await room.get(session.id)).toMatchObject({ credential: "changed" });
    for (let i = 0; i < 20 && (await works(() => story.may(used, there))); i++) await Bun.sleep(500);
    expect(await works(() => story.may(used, there))).toBe(false);
    expect(await works(async () => story.may(await login(), there))).toBe(true);
    expect((await refused(room.start("nothing"))).code).toBe("not_found");
  } finally {
    room.close();
  }
}

const place = ({ host, port, database, tls }: any) => ({ host, port, tls, ...(database && { database }) });
const accounts = ["app_a", "app_b"];
const grant =
  (kind: Parameters<typeof sql>[0], database: string | undefined, ...statements: string[]) =>
  (settings: any) =>
    sql(kind, database)(
      settings,
      {},
      ...accounts.flatMap((name) => statements.map((one) => one.replaceAll("$", name))),
    );
const drop = { rule: "DROP *", command: "drop table orders" };
let machineKey = "";
const machine: Story = {
  connection: "ssh",
  // A server that runs as root, because another one lets nobody in but itself.
  async start() {
    const script = `ssh-keygen -A; echo 'root:${password}' | chpasswd; ${accounts
      .map((name) => `adduser -D ${name}; echo '${name}:Old-password-1' | chpasswd`)
      .join("; ")}; exec /usr/sbin/sshd -D -e -p 22 -o PermitRootLogin=yes -o PasswordAuthentication=yes`;
    const settings = await running(
      "ssh",
      "accounts-ssh",
      [...port(32223, 22), "--entrypoint", "sh"],
      "panubo/sshd:latest",
      ["-c", script],
      { host, port: 32_223, user: "root", password },
    );
    machineKey = await docker("exec", "hirz-test-accounts-ssh", "cat", "/etc/ssh/ssh_host_ed25519_key.pub");
    return settings;
  },
  may: (fields, settings) => as("ssh", settings, fields).as((run: any) => run("whoami")),
  rotation: { kind: "unix-linux-local-account", settings: { accounts, sudo: false } },
};
const stories: { [K in AccountKind]?: Told } = {
  postgresql: {
    story: databases.postgresql!,
    grants: grant("postgresql", "hirz_story", "grant select on orders to $"),
    settings: (one) => ({ ...place(one), database: "hirz_story" }),
    asks: "select rolname from pg_roles where rolname = 'app_a'",
    ...{ says: "app_a", never: drop },
  },
  cockroachdb: {
    story: {
      ...databases.postgresql!,
      start: () => {
        const certs = "--certs-dir=/tmp/certs";
        const ca = "--ca-key=/tmp/ca.key";
        const first = `cockroach sql ${certs} -e "create user if not exists boss with password '${password}'; grant admin to boss; create database if not exists hirz_story"`;
        const all = [
          `mkdir -p /tmp/certs && cockroach cert create-ca ${certs} ${ca} --overwrite`,
          `cockroach cert create-node localhost 127.0.0.1 ${certs} ${ca} --overwrite`,
          `cockroach cert create-client root ${certs} ${ca} --overwrite`,
          `(until ${first}; do sleep 1; done) & exec cockroach start-single-node ${certs} --store=type=mem,size=0.2`,
        ].join("; ");
        return running(
          "postgresql",
          "cockroachdb",
          [...port(36_257, 26_257), "--entrypoint", "bash"],
          "cockroachdb/cockroach:latest",
          ["-c", all],
          { host, port: 36_257, user: "boss", password, database: "hirz_story", tls: "trust" },
        );
      },
    },
    grants: grant("postgresql", "hirz_story", "grant select on orders to $"),
    settings: (one) => ({ ...place(one), database: "hirz_story" }),
    asks: "select current_user as who",
    ...{ says: "app_", never: drop },
  },
  mysql: {
    story: databases.mysql!,
    grants: grant("mysql", undefined, "grant select on shop.* to $"),
    settings: (one) => ({ ...place(one), database: "shop" }),
    asks: "select current_user() as who",
    ...{ says: "app_", never: drop },
  },
  mssql: {
    story: databases.mssql!,
    grants: grant(
      "mssql",
      "shop",
      "if user_id('$') is null create user $ for login $",
      "grant select on dbo.orders to $",
    ),
    settings: (one) => ({ ...place(one), database: "shop" }),
    asks: "select db_name() as here",
    ...{ says: "shop", never: drop },
  },
  oracledb: {
    story: databases.oracle!,
    grants: grant("oracle", undefined, "grant select on shop.orders to $"),
    settings: ({ host, port, service, tls }) => ({ host, port, service, tls }),
    asks: "select user from dual",
    ...{ says: "APP_", never: drop, browser: true },
  },
  clickhouse: {
    story: databases.clickhouse!,
    grants: grant("clickhouse", undefined, "grant select on default.orders to $"),
    settings: () => ({ host: "127.0.0.1", port: 38_123, tls: "off" }),
    asks: "select currentUser() as who",
    ...{ says: "app_", never: drop },
  },
  mongodb: {
    story: databases["mongo-db"]!,
    grants: (settings) =>
      as("mongodb", settings).as({}, async (run: any) => {
        for (const name of accounts)
          await run("admin", { grantRolesToUser: name, roles: [{ role: "read", db: "shop" }] });
      }),
    settings: ({ hosts: [at], tls }) => ({
      ...{ host: "127.0.0.1", port: Number(at.split(":")[1]), tls },
      ...{ database: "shop", signsInAt: "admin" },
    }),
    asks: '{"find": "orders"}',
    ...{ says: "columns", never: { rule: "drop *", command: '{"drop": "orders"}' } },
    // Whoever signs in with SCRAM wants a proof of the password, and nobody there knows theirs.
    near: { may: {}, settings: (port) => ({ hosts: [`127.0.0.1:${port}`], user: undefined, password: undefined }) },
  },
  ssh: {
    story: machine,
    grants: async () => undefined,
    settings: ({ host, port }) => ({ host, port, hostKey: machineKey }),
    asks: "whoami",
    ...{ says: "app_", never: { rule: "rm *", command: "rm -rf /config/precious" } },
  },
  redis: {
    story: databases.redis!,
    grants: (settings) =>
      as("redis", settings).as({}, async (call: any) => {
        for (const name of accounts) await call("ACL", "SETUSER", name, "resetkeys", "~cache:*", "+get");
      }),
    settings: place,
    asks: "GET cache:1",
    ...{ says: "yes", never: { rule: "FLUSHALL*", command: "FLUSHALL" }, turns: { accounts: ["app_a"] } },
  },
};
for (const [kind, told] of Object.entries(stories)) real(kind, () => session(kind as AccountKind, told));

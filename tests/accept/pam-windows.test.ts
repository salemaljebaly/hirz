import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import type { ScreenInput } from "@hirz/screen";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { accountRoom } from "../support/accounts";
import { until } from "../support/cli";
import { desktop, windowsDomain } from "../support/office";
import { owner, refused, type TestServer, testServer } from "../support/server";
import { credentialServices, type KeyService } from "../support/services/credentials";
import { Road } from "../support/syncs";

/**
 * Screens of servers, over the real protocol of Windows. The desktop is one of
 * FreeRDP, which asks for the password the way Windows does. The directory is
 * Samba, and the computer whose local account changes is played.
 */
const { rotations, folders, connections, accountSessions, projects } = contract;
const box = credentialServices.windows!() as KeyService;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
beforeAll(async () => {
  const road = new Road();
  road.use(box);
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: road.send });
  boss = await owner(server, "Boss");
  project = (await boss.call(projects.create, { body: { name: "Office" } })).slug;
}, 60_000);
afterAll(() => server?.stop(), 60_000);

/** The places on the keyboard that write a text without capitals. */
const rows = { 2: "1234567890-=", 16: "qwertyuiop[]", 30: "asdfghjkl;'", 44: "zxcvbnm,./", 57: " " };
const code = (letter: string) => {
  const [first, row] = Object.entries(rows).find(([, row]) => row.includes(letter))!;
  return Number(first) + row.indexOf(letter);
};
const press = (key: number): ScreenInput[] => [{ key: [key, true] }, { key: [key, false] }];
const typed = (text: string) => [...[...text].flatMap((letter) => press(code(letter))), ...press(28)];

type Place = {
  path: string;
  account: string;
  kind: "windows" | "windows-ad";
  connection: [string, object];
  rotation: { kind: string; settings: object };
  /** Settings of the account, without the password. */
  settings: object;
  passwordName: string;
  there: Awaited<ReturnType<typeof desktop>>;
};
async function session({ path, account, kind, connection, rotation, settings, passwordName, there }: Place) {
  const room = accountRoom({ boss, project, server }, path);
  try {
    const made = await boss.call(connections.create, {
      body: { kind: connection[0], name: kind, settings: connection[1] } as never,
    });
    await boss.call(folders.create, { project, body: { environment: "dev", path } });
    const { id } = await boss.call(rotations.create, {
      project,
      body: { ...rotation, name: kind, connection: made.id, environment: "dev", path } as never,
    });
    /** What the domain or the computer knows now, the desktop knows too. */
    const turn = async () => {
      await runRotation(server.services, { id });
      const password = (await room.values())[passwordName]!;
      await there.accept(password);
      return password;
    };
    const used = await turn();
    const { id: template } = await room.template({ change: "after" });
    const place = { host: "localhost", port: there.port, ...settings, password: room.source(passwordName) };
    expect(await room.add(account, kind, place, { template })).toMatchObject({ health: "works", changes: "rotation" });

    // A wrong password is told as one.
    await room.write({ WRONG: "not-the-password" });
    const lock = { ...place, password: room.source("WRONG") };
    expect((await refused(room.add(`${account}-wrong`, kind, lock))).message).toContain(
      "Windows does not accept the user or the password.",
    );

    const { session, token } = await room.start(account);
    await expect(room.join(token, "terminal")).rejects.toThrow("has no terminal");
    const screen = await room.join(token, "screen");
    expect(screen.hello).toMatchObject({ width: 1024, height: 768 });
    let pictures = 0;
    screen.hear(({ picture }) => {
      if (!picture) return;
      pictures++;
      expect(Buffer.from(picture.subarray(9, 12)).toString()).toBe("PNG");
      screen.say({ took: 1 });
    });
    await until(() => pictures > 0);
    // Into the window, and a command that leaves something behind.
    screen.say({
      input: [{ move: [300, 250] }, { button: [0, true] }, { button: [0, false] }] satisfies ScreenInput[],
    });
    screen.say({ input: typed("cd /tmp; mkdir seen") });
    await until(async () => (await there.sh("ls /tmp")).includes("seen"));
    await until(() => pictures > 1);

    const from = performance.now();
    await boss.call(accountSessions.end, { project, session: session.id });
    expect(await screen.over).toStartWith("ended:");
    expect(performance.now() - from).toBeLessThan(2000);
    await expect(room.join(token, "screen")).rejects.toThrow();

    const { frames, said } = await room.recording(session.id);
    expect(said("size").toString()).toBe("1024x768");
    expect(frames.filter(({ kind }) => kind === "screen").length).toBeGreaterThan(1);
    expect(said("in").toString()).toContain('"key"');
    for (const { data } of frames) expect(Buffer.from(data, "base64").toString("latin1")).not.toContain(used);

    // The password that the session used opens nothing any more.
    const next = await turn();
    await dueSessions(server.services);
    expect(next).not.toBe(used);
    expect(await room.get(session.id)).toMatchObject({ credential: "changed" });
    await room.write({ OLD: used });
    const old = room.add(`${account}-old`, kind, { ...place, password: room.source("OLD") });
    expect((await refused(old)).message).toContain("Windows does not accept the user or the password.");
    const again = await room.start(account);
    const second = await room.join(again.token, "screen");
    expect(second.hello.width).toBe(1024);
    second.close();
  } finally {
    room.close();
  }
}

test("the local account of a Windows computer: connect, record, end, and change afterwards", async () => {
  const there = await desktop("app-a");
  try {
    await session({
      ...{ path: "/box", account: "box", kind: "windows", connection: box.connection as [string, object], there },
      rotation: { kind: "windows-local-account", settings: { accounts: ["app-a"] } },
      settings: { username: "app-a" },
      passwordName: "WINDOWS_PASSWORD",
    });
  } finally {
    await there.stop();
  }
}, 120_000);

test("an account of a directory: connect, record, end, and change afterwards", async () => {
  const [domain, there] = await Promise.all([windowsDomain(), desktop("lina", "corp.test")]);
  try {
    await domain.user("lina");
    await session({
      ...{ path: "/corp", account: "corp", kind: "windows-ad", connection: ["ldap", domain.settings], there },
      rotation: { kind: "ldap-password", settings: { type: "active-directory", accounts: ["lina@corp.test"] } },
      settings: { username: "lina", domain: "corp.test" },
      passwordName: "LDAP_PASSWORD",
    });
  } finally {
    await Promise.all([domain.stop(), there.stop()]);
  }
}, 180_000);

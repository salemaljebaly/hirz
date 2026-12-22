import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { plant } from "../support/canaries";
import { type Client, join, owner, type TestServer, testServer } from "../support/server";

const { events, projects, secrets, tokens } = contract;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  ({ slug: project } = await boss.call(projects.create, { body: { name: "Shop" } }));
}, 30_000);
afterAll(() => server.stop());

const write = (name: string, environment = "dev") =>
  boss.call(secrets.write, { project, body: { environment, secrets: [{ name, value: plant(`v ${name}`) }] } });

/** A small reader of server-sent events that keeps to the standard: an id without data still counts. */
async function listen(client: Client, options: { last?: string; query?: string } = {}) {
  const response = await client.fetch(`/v1/projects/${project}/events/stream${options.query ?? ""}`, {
    headers: options.last ? { "last-event-id": options.last } : {},
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const seen: { id: string; kind: string; data: any }[] = [];
  const reader = response.body!.getReader();
  const state = { last: options.last ?? "", ended: false };
  const work = (async () => {
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const pieces = text.split("\n\n");
      text = pieces.pop()!;
      for (const piece of pieces) {
        const fields = Object.fromEntries(piece.split("\n").map((line) => line.split(/: (.*)/s) as [string, string]));
        if (fields.id) state.last = fields.id;
        if (fields.data) seen.push(JSON.parse(fields.data));
      }
    }
    state.ended = true;
  })();
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await Bun.sleep(25);
    if (!ready()) throw new Error(`Only saw ${JSON.stringify(seen)}`);
  };
  await until(() => state.last !== "");
  return { seen, state, until, stop: () => reader.cancel().then(() => work) };
}
const names = (seen: { data: any }[]) => seen.flatMap((e) => e.data.changes.map((c: { name: string }) => c.name));

test("a client that reconnects with its last event id misses nothing", async () => {
  const first = await listen(boss);
  // It has seen no event yet, and still knows where to go on.
  await first.stop();
  await write("BETWEEN");
  const wanted = Array.from({ length: 60 }, (_, i) => `NAME_${i}`);
  const all: string[] = [];
  let { last } = first.state;
  // Many write at the same time while the connection breaks again and again.
  const writing = Promise.all(
    [0, 1, 2, 3].map(async (lane) => {
      for (let i = lane; i < wanted.length; i += 4) await write(wanted[i]!, lane % 2 ? "dev" : "prod");
    }),
  );
  while (all.length < 61) {
    const now = await listen(boss, { last });
    await now.until(() => now.seen.length > 0 || all.length >= 61);
    await now.stop();
    all.push(...names(now.seen));
    last = now.state.last;
  }
  await writing;
  expect(all[0]).toBe("BETWEEN");
  expect(all.slice().sort()).toEqual([...wanted, "BETWEEN"].sort());
}, 30_000);

test("an event arrives at once, only where it is wanted", async () => {
  const live = await listen(boss, { query: "?kinds=secrets.changed&environment=prod" });
  await write("QUIET");
  const started = Date.now();
  await write("LOUD", "prod");
  await live.until(() => live.seen.length > 0);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(names(live.seen)).toEqual(["LOUD"]);
  await live.stop();
});

test("nobody hears about names that they may not see, and a token that is taken away ends the stream", async () => {
  const kim = await join(server, boss, "Kim");
  const principal = { kind: "user" as const, id: kim.person.id };
  await boss.call(projects.grant, {
    project,
    body: {
      principal,
      rules: [
        { effect: "allow", actions: ["project.read"] },
        { effect: "allow", actions: ["secrets.list"], environments: ["dev"] },
      ],
    },
  });
  const made = await kim.call(tokens.create, { body: { name: "stream", days: 1 } });
  const program = server.client();
  program.token = made.token;
  const live = await listen(program);
  await write("HIDDEN", "prod");
  await write("SHOWN");
  await live.until(() => live.seen.length > 0);
  expect(names(live.seen)).toEqual(["SHOWN"]);
  expect(JSON.stringify(live.seen)).not.toContain("HIDDEN");
  const listed = await program.call(events.list, { project, query: { last: "true" } });
  expect(JSON.stringify(listed)).not.toContain("HIDDEN");
  await kim.call(tokens.revoke, { token: made.id });
  await write("AFTER");
  await live.until(() => live.state.ended);
  expect(names(live.seen)).toEqual(["SHOWN"]);
});

test("whoever was away for longer than events are kept is told so", async () => {
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select max(number)::int as n from project_events`,
  );
  await server.database.system.execute(sql`delete from project_events where number < ${rows[0]!.n}`);
  const live = await listen(boss, { last: "1" });
  await live.until(() => live.seen.length > 1);
  expect(live.seen[0]).toMatchObject({ kind: "events.lost", data: { after: 1, until: rows[0]!.n - 1 } });
  expect(live.seen[1]!.id).toBe(String(rows[0]!.n));
  await live.stop();
});

import { expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { remind } from "../../apps/api/src/modules/reminders";
import { start } from "../../apps/api/src/services";
import { join, owner, testServer } from "../support/server";

const place = { environment: "dev" };

test("tags, comments and metadata are kept, found and changed without touching the value", async () => {
  const server = await testServer();
  const boss = await owner(server);
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  for (const name of ["billing", "eu"])
    await boss.call(contract.secrets.createTag, { project: "shop", body: { name } });
  const write = (secret: object) =>
    boss.call(contract.secrets.write, { project: "shop", body: { ...place, secrets: [{ name: "KEY", ...secret }] } });
  await write({ value: "one", comment: "From the old bank", tags: ["billing"], metadata: { team: "money" } });
  const read = () =>
    boss.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } });
  expect(await read()).toMatchObject({
    value: "one",
    comment: "From the old bank",
    tags: ["billing"],
    metadata: { team: "money" },
  });
  await write({ tags: ["billing", "eu"] });
  expect(await read()).toMatchObject({
    value: "one",
    comment: "From the old bank",
    tags: ["billing", "eu"],
  });
  // Without the value, so that a form can be filled in; a list does not open every secret for it.
  const closed = await boss.call(contract.secrets.get, { project: "shop", name: "KEY", query: place });
  expect(closed).toMatchObject({ value: null, comment: "From the old bank", metadata: { team: "money" } });
  const { items } = await boss.call(contract.secrets.list, { project: "shop", query: place });
  expect(items[0]).toMatchObject({ value: null, comment: null, metadata: null });
  await server.stop();
});

test("a reminder is sent once on its day, in the organisation's time zone", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  const other = await join(server, boss, "Other");
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: {
      ...place,
      secrets: [
        { name: "DUE", value: "a value that is due", reminder: { everyDays: 30, note: "Ask the bank" } },
        { name: "LATER", value: "a value for later", reminder: { everyDays: 90 } },
      ],
    },
  });
  const db = server.database.system;
  // Two zones that are never on the same side of nine in the morning, whenever this test runs.
  const { rows } = await db.execute<{ early: string; late: string; ready: string }>(sql`
    with zones as (select name, extract(hour from now() at time zone name) as hour, now() at time zone name as local
      from pg_timezone_names where name like 'Etc/GMT%')
    select (select name from zones where hour < 9 order by hour desc limit 1) as early,
      (select name from zones where hour >= 9 order by hour limit 1) as ready`);
  const { early, ready } = rows[0]!;
  const inZone = async (zone: string, day: string) => {
    await db.execute(sql`update organizations set time_zone = ${zone}`);
    await db.execute(
      sql`update secrets set remind_on = (now() at time zone ${zone})::date + ${day}::int where name = 'DUE'`,
    );
  };
  const worker = await start(server.config, { worker: true, mail: async (mail) => void server.mails.push(mail) });
  const sent = () => server.mails.filter((mail) => mail.subject.startsWith("Time to change"));

  await inZone(ready, "1");
  await remind(worker);
  await inZone(early, "0");
  await remind(worker);
  const waiting = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from jobs.job where name = 'mail.send'`,
  );
  expect(waiting.rows[0]!.n).toBe(0);

  await inZone(ready, "0");
  // Three workers wake up at the same moment.
  await Promise.all([remind(worker), remind(worker), remind(worker)]);
  await work(worker);
  for (let i = 0; i < 100 && !sent().length; i++) await Bun.sleep(100);
  await remind(worker);
  await Bun.sleep(2_500);
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatchObject({ to: boss.person.email, subject: "Time to change DUE in Shop" });
  expect(sent()[0]!.to).not.toBe(other.person.email);
  expect(sent()[0]!.text).toContain("Ask the bank");
  expect(sent()[0]!.text).not.toContain("a value that is due");
  const next = await db.execute<{ days: number }>(
    sql`select remind_on - (now() at time zone ${ready})::date as days from secrets where name = 'DUE'`,
  );
  expect(next.rows[0]!.days).toBe(30);
  await worker.stop();
  await server.stop();
}, 40_000);

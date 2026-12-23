import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { authorityVersions, certificateAuthorities, notices as noticeRows, certificates as rows } from "@hirz/db";
import { eq } from "drizzle-orm";
import { words } from "../../apps/api/src/core/words";
import { tellEndings } from "../../apps/api/src/modules/certificates/alerts";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import { acmeClient } from "../support/acme";
import { at, certificateServer, started } from "../support/certificates";
import { type Client, join, refused } from "../support/server";

const { authorities, certificateProfiles, certificates, events, notices, projects } = contract;
const DAY = 86_400_000;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let top: Awaited<ReturnType<typeof started>>;
beforeAll(async () => {
  ({ server, boss } = await certificateServer());
  top = await started(boss, ["shop.internal"]);
  // Issued without a renewal, so each one is somebody's work.
  await boss.call(certificateProfiles.update, { ...at, profile: "default", body: { renewDays: null } });
}, 60_000);
afterAll(() => server.stop(), 30_000);
beforeEach(async () => {
  await server.services.system.delete(noticeRows);
});

const issue = async (names: string[], who: Client = boss) =>
  (await who.call(certificates.create, { ...at, body: { profile: "default", names } })).certificate!;
/** The certificate as if this many days were left of a life of so many. */
const left = (id: string, days: number, life = 90) =>
  server.services.system
    .update(rows)
    .set({ startsAt: new Date(Date.now() + (days - life) * DAY), endsAt: new Date(Date.now() + days * DAY - 60_000) })
    .where(eq(rows.id, id));
const heard = async (who: Client = boss) =>
  (await who.call(notices.list, { query: { limit: 50 } })).items
    .filter(({ kind }) => kind === "certificate-ending")
    .map(({ data }) => (data.kind === "many" ? `${data.count} at once` : `${data.name} ${data.days}`))
    .reverse();
const happened = async (id: string) =>
  (await boss.call(events.list, { ...at, query: { limit: 200 } })).items
    .filter(({ kind, data }) => kind === "certificate.ending" && data.id === id)
    .map(({ data }) => (data as { days: number }).days);

test("each of the chosen days is told once, to the owner and the administrators, and the end as well", async () => {
  const adam = await join(server, boss, "Adam");
  await boss.call(projects.grant, {
    ...at,
    body: {
      principal: { kind: "user", id: adam.person.id },
      rules: [{ effect: "allow", actions: ["project.read", "certificates.read", "certificates.issue"] }],
    },
  });
  const eve = await join(server, boss, "Eve");
  const one = await issue(["a.shop.internal"], adam);
  const told: string[] = [];
  for (let day = 45; day >= -3; day--) {
    await left(one.id, day);
    // Two workers and one that comes again right away.
    await Promise.all([tellEndings(server.services), tellEndings(server.services)]);
    await tellEndings(server.services);
    const now = await heard(adam);
    if (now.length > told.length) told.push(`${day}: ${now.slice(told.length).join()}`);
  }
  const name = "a.shop.internal";
  expect(told).toEqual([`30: ${name} 30`, `14: ${name} 14`, `7: ${name} 7`, `1: ${name} 1`, `0: ${name} 0`]);
  expect(await heard()).toHaveLength(5);
  expect(await heard(eve)).toEqual([]);
  expect(await happened(one.id)).toEqual([30, 14, 7, 1, 0]);
}, 60_000);

test("days that were slept through become one alert, with what is left now", async () => {
  const one = await issue(["b.shop.internal"]);
  await left(one.id, 5);
  await tellEndings(server.services);
  expect(await heard()).toEqual(["b.shop.internal 7"]);
}, 20_000);

test("the project chooses its days, and a wish that makes no sense is refused", async () => {
  const change = (certificateAlerts: number[]) => boss.call(projects.update, { ...at, body: { certificateAlerts } });
  expect((await change([3, 60, 3])).certificateAlerts).toEqual([60, 3]);
  for (const wrong of [[0], [366], [1.5], Array.from({ length: 11 }, (_, i) => i + 1)])
    expect((await refused(change(wrong))).status).toBe(400);
  const one = await issue(["c.shop.internal"]);
  const told = async (day: number) => {
    await left(one.id, day, 200);
    await tellEndings(server.services);
    return heard();
  };
  expect(await told(61)).toEqual([]);
  expect(await told(60)).toEqual(["c.shop.internal 60"]);
  expect(await told(30)).toHaveLength(1);
  expect(await told(3)).toHaveLength(2);
  await change([]);
  // Whoever wants none still hears when it is over.
  const other = await issue(["d.shop.internal"]);
  await left(other.id, 20);
  await tellEndings(server.services);
  expect(await happened(other.id)).toEqual([]);
  await left(other.id, 0);
  await tellEndings(server.services);
  expect(await happened(other.id)).toEqual([0]);
  await change([30, 14, 7, 1]);
}, 30_000);

test("what renews itself is told only when that goes wrong, and never after it went well", async () => {
  await boss.call(certificateProfiles.create, {
    ...at,
    body: { name: "self", authority: top.authority.id, renewDays: 30 },
  });
  const made = await boss.call(certificates.create, { ...at, body: { profile: "self", names: ["e.shop.internal"] } });
  const { id } = made.certificate!;
  await left(id, 14);
  await tellEndings(server.services);
  expect(await heard()).toEqual([]);

  const due = async () => {
    await server.services.system
      .update(rows)
      .set({ nextTryAt: new Date(0) })
      .where(eq(rows.id, id));
    await dueCertificates(server.services);
  };
  await boss.call(authorities.update, { ...at, authority: top.authority.id, body: { state: "off" } });
  await due();
  expect(await heard()).toEqual(["e.shop.internal 14"]);
  await boss.call(authorities.update, { ...at, authority: top.authority.id, body: { state: "on" } });
  await left(id, 1);
  await due();
  expect(await heard()).toHaveLength(1);
  // The new one counts from the beginning again.
  await left(id, 0);
  await tellEndings(server.services);
  expect(await happened(id)).toEqual([14, 0]);
}, 30_000);

test("a certificate for a few days does not begin with an alarm", async () => {
  const one = await issue(["short.shop.internal"]);
  const told = async (days: number) => {
    await left(one.id, days, 6);
    await tellEndings(server.services);
    return (await heard()).map((text) => text.split(" ")[1]);
  };
  expect(await told(6)).toEqual([]);
  expect(await told(4)).toEqual([]);
  expect(await told(1)).toEqual(["1"]);
  const hours = await issue(["hours.shop.internal"]);
  await left(hours.id, 0.9, 1);
  await tellEndings(server.services);
  expect(await happened(hours.id)).toEqual([]);
  await left(hours.id, 0.4, 1);
  await tellEndings(server.services);
  expect(await happened(hours.id)).toEqual([1]);
}, 30_000);

test("many at once are one notice, and each of them is still an event", async () => {
  const all = await Promise.all(Array.from({ length: 7 }, (_, i) => issue([`many${i}.shop.internal`])));
  await Promise.all(all.map(({ id }) => left(id, 7)));
  await tellEndings(server.services);
  expect(await heard()).toEqual(["7 at once"]);
  for (const { id } of all) expect(await happened(id)).toEqual([7]);
}, 30_000);

test("a root is told long before it ends, and one that renews itself only when it cannot", async () => {
  const { system } = server.services;
  const left = async (id: string, days: number, life: number) => {
    const row = {
      startsAt: new Date(Date.now() + (days - life) * DAY),
      endsAt: new Date(Date.now() + days * DAY - 60_000),
    };
    await system.update(authorityVersions).set(row).where(eq(authorityVersions.authorityId, id));
  };
  const told = async (id: string, days: number, life: number) => {
    await left(id, days, life);
    await tellEndings(server.services);
    return heard();
  };
  expect(await told(top.root.id, 366, 3650)).toEqual([]);
  expect(await told(top.root.id, 365, 3650)).toEqual(["Shop root 365"]);
  expect(await told(top.root.id, 200, 3650)).toHaveLength(1);
  expect(await told(top.root.id, 170, 3650)).toEqual(["Shop root 365", "Shop root 180"]);
  expect(await told(top.authority.id, 80, 1825)).toHaveLength(2);
  const problem = "Shop root ends at the same time.";
  await system
    .update(certificateAuthorities)
    .set({ nextRenewalAt: null, problem })
    .where(eq(certificateAuthorities.id, top.authority.id));
  expect(await told(top.authority.id, 80, 1825)).toHaveLength(3);
  const { items } = await boss.call(events.list, { ...at, query: { limit: 200 } });
  const kinds = items
    .filter(({ kind }) => kind === "authority.ending")
    .map(({ data }) => (data as { days: number }).days);
  expect(kinds.sort((a, b) => b - a)).toEqual([365, 180, 90]);
}, 30_000);

test("a program that began anew is not reported for its old certificate, but one that has stopped is", async () => {
  const program = await boss.call(contract.certificateClients.create, {
    ...at,
    body: { name: "web", kind: "acme", profile: "default" },
  });
  const issued = async (host: string) => {
    const client = await acmeClient(program.address, program);
    await client.register();
    await client.issue(host);
    const { items } = await boss.call(certificates.list, { ...at, query: { search: host } });
    return items.map(({ id }) => id);
  };
  const [old] = await issued("web.shop.internal");
  await left(old!, 7);
  await issued("web.shop.internal");
  const [alone] = await issued("alone.shop.internal");
  await left(alone!, 7);
  await tellEndings(server.services);
  expect(await heard()).toEqual(["alone.shop.internal 7"]);
}, 30_000);

test("the words of the mail say what ends and when, in both languages", async () => {
  const say = (language: "en" | "ar", days: string, kind = "certificate") =>
    words[language].notices["certificate-ending"]({ kind, name: "a.test", project: "Shop", days, count: "9" });
  expect(say("en", "14")).toBe("The certificate for a.test in Shop ends in 14 days");
  expect(say("en", "1", "authority")).toBe("The authority a.test in Shop ends in a day");
  expect(say("en", "0")).toBe("The certificate for a.test in Shop has ended");
  expect(say("en", "0", "many")).toBe("9 certificates in Shop end soon, or have ended");
  expect(say("ar", "7").replaceAll(/[\u2068\u2069]/g, "")).toBe("شهادة a.test في Shop تنتهي بعد 7 أيام");
});

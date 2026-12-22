import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type WebhookKind } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { deliverWebhooks } from "../../apps/api/src/modules/events/deliver";
import { start } from "../../apps/api/src/services";
import { plant } from "../support/canaries";
import { network } from "../support/clouds";
import { join, owner, type TestServer, testServer } from "../support/server";

const { groups, notices, policies, projects, requests, secrets, webhooks } = contract;
let got: { host: string; body: any }[] = [];
const take = async (request: Request) => {
  got.push({ host: new URL(request.url).host, body: await request.json() });
  return new Response("ok");
};
let server: TestServer;
let worker: Awaited<ReturnType<typeof start>>;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
beforeAll(async () => {
  const send = network({ "hooks.slack.com": take, "flow.example": take });
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send });
  worker = await start(server.config, { worker: true, send, mail: async (mail) => void server.mails.push(mail) });
  await work(worker);
  boss = await owner(server, "Boss");
  ({ slug: project } = await boss.call(projects.create, { body: { name: "Shop" } }));
}, 30_000);
afterAll(async () => {
  await worker.stop();
  await server.stop();
});
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 100 && !ready(); i++) await Bun.sleep(100);
  // Whatever would come twice comes now.
  await Bun.sleep(1200);
};
const speak = (client: { fetch: typeof boss.fetch }, language: string) =>
  client.fetch("/api/auth/update-user", { method: "POST", body: { language } });
const add = async (name: string, role = "developer") => {
  const person = await join(server, boss, name);
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: person.person.id }, role },
  });
  return person;
};

const mailsTo = ({ person }: { person: { email: string } }) =>
  server.mails.filter((mail) => mail.to === person.email && !mail.subject.includes("invites you"));

test("approvers are told once per request, in their language", async () => {
  const [ann, omar, dev] = [await add("Ann"), await add("Omar"), await add("Dev")];
  expect((await speak(omar, "ar")).ok).toBe(true);
  expect((await speak(omar, "xx")).ok).toBe(false);
  // Omar is an approver by himself, through a group, and in both steps.
  const { id: team } = await boss.call(groups.create, { body: { name: "Approvers" } });
  for (const { person } of [ann, omar])
    await boss.call(groups.add, { group: team, body: { kind: "user", id: person.id } });
  const both = [
    { kind: "group" as const, id: team },
    { kind: "user" as const, id: omar.person.id },
  ];
  await boss.call(policies.create, {
    project,
    body: {
      name: "Two pairs of eyes",
      kind: "change",
      environments: ["prod"],
      path: "/**",
      steps: [
        { approvers: both, needed: 1 },
        { approvers: both, needed: 1 },
      ],
    },
  });
  await dev
    .call(secrets.write, {
      project,
      body: { environment: "prod", message: "New key", secrets: [{ name: "API_KEY", value: plant("new api key") }] },
    })
    .catch(() => undefined);
  const { items } = await ann.call(requests.list, {});
  const id = items[0]!.id;

  await until(() => mailsTo(ann).length > 0 && mailsTo(omar).length > 0);
  expect(mailsTo(ann).map((m) => m.subject)).toEqual(["Dev asks to change secrets in Shop"]);
  expect(mailsTo(omar).map((m) => m.subject.replace(/[\u2068\u2069]/g, ""))).toEqual(["Dev يطلب تغيير أسرار في Shop"]);
  expect(mailsTo(omar)[0]!.text).toContain(`/requests/shop/${id}`);
  await ann.call(requests.review, { project, request: id, body: { decision: "approve", comment: "" } });
  await until(() => true);
  expect([mailsTo(ann).length, mailsTo(omar).length]).toEqual([1, 1]);
  await omar.call(requests.review, { project, request: id, body: { decision: "approve", comment: "" } });
  await until(() => mailsTo(dev).length > 0);
  expect(mailsTo(dev).map((m) => m.subject)).toEqual(["Your request in Shop was approved and is saved"]);
  // The same is there in the product, and only for the one it is for.
  const seen = await omar.call(notices.list, {});
  expect(seen).toMatchObject({
    unread: 1,
    items: [{ kind: "request-open", read: false, page: `/requests/shop/${id}` }],
  });
  await omar.call(notices.read, { body: {} });
  expect((await omar.call(notices.list, {})).unread).toBe(0);
  expect((await ann.call(notices.list, {})).unread).toBe(1);
  expect(JSON.stringify([...server.mails, seen])).not.toContain("new api key");
}, 40_000);

test("somebody who wants no mail still sees it in the product", async () => {
  const [quiet, asks] = [await add("Quiet", "admin"), await add("Asks")];
  await quiet.call(notices.updateSettings, { body: { withoutMail: ["request-open"] } });
  await asks.call(requests.ask, {
    project,
    body: { environment: "prod", path: "/", actions: ["secrets.read"], hours: 1, reason: "Look at a fault" },
  });
  await until(() => server.mails.some((m) => m.to === boss.person.email && m.subject.startsWith("Asks asks")));
  expect(mailsTo(quiet)).toEqual([]);
  expect((await quiet.call(notices.list, {})).items.map((n) => n.kind)).toEqual(["request-open"]);
}, 30_000);

test("Slack, Teams and mail get a sentence in the language of the channel", async () => {
  const { slug } = await boss.call(projects.create, { body: { name: "Pay <!channel>", slug: "pay" } });
  const make = (kind: WebhookKind, settings: Record<string, unknown>, language: "en" | "ar" = "en") =>
    boss.call(webhooks.create, { project: slug, body: { kind, name: kind, settings, language } });
  await make("slack", { url: plant("https://hooks.slack.com/services/T0/B0/token") });
  await make("teams", { url: plant("https://flow.example/workflow?sig=token") }, "ar");
  await make("email", { to: [boss.person.email] });
  const listed = JSON.stringify(await boss.call(webhooks.list, { project: slug }));
  expect(listed).not.toContain("sig=token");
  got = [];
  server.mails.length = 0;
  await boss.call(secrets.write, {
    project: slug,
    body: {
      environment: "dev",
      secrets: ["A_KEY", "B_KEY", "C_KEY"].map((name) => ({ name, value: plant(`value of ${name}`) })),
    },
  });
  await deliverWebhooks(server.services, {});
  await until(() => got.length > 1 && server.mails.length > 0);
  const slack = got.find((g) => g.host === "hooks.slack.com")!.body;
  expect(slack.text).toBe("Boss changed 3 secrets in Pay &lt;!channel&gt;, dev");
  expect(slack.blocks[1].text.text).toBe("`A_KEY`  `B_KEY`  `C_KEY`");
  const teams = got.find((g) => g.host === "flow.example")!.body.attachments[0].content;
  expect(teams.rtl).toBe(true);
  expect(teams.body[0].inlines[0].text.replace(/[\u2068\u2069]/g, "")).toBe("Boss غيّر 3 أسرار في Pay <!channel>، dev");
  expect(server.mails[0]).toMatchObject({
    to: boss.person.email,
    subject: "Boss changed 3 secrets in Pay <!channel>, dev",
  });
  expect(JSON.stringify([got, server.mails])).not.toContain("value of");
  // Somebody who left hears nothing more.
  await server.database.system.execute(sql`update members set suspended_at = now() where user_id = ${boss.person.id}`);
  server.mails.length = 0;
  await server.database.system.execute(sql`update webhooks set position = position - 1`);
  await deliverWebhooks(server.services, {});
  expect(server.mails).toEqual([]);
}, 30_000);

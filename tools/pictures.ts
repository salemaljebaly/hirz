/**
 * Takes the pictures of the README from the real product, with the data of a
 * shop that does not exist: `bun run pictures`. Take them again when a screen
 * in them changes. It needs the PostgreSQL of the tests.
 */
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import type { Page } from "playwright-core";
import { testBrowser } from "../tests/support/browser";
import { ask, customer } from "../tests/support/customer";
import { join, owner } from "../tests/support/server";

const folder = `${import.meta.dir}/../docs/pictures`;
mkdirSync(folder, { recursive: true });
const project = "shop";
const { accounts, agentServices, agentSessions, broker, bundles, groups, machines, organizations } = contract;
const { policies, projects, proxies, secrets } = contract;

const [hirz, shop] = await Promise.all([testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }), customer()]);
const user = `${shop.database}_app`;
try {
  const lina = await owner(hirz, "Lina Haddad");
  await lina.call(organizations.update, { body: { name: "Harbor Coffee" } });
  await lina.call(projects.create, { body: { name: "Shop", description: "The shop and its checkout" } });
  const { id: projectId } = await lina.call(projects.get, { project });
  const omar = await join(hirz, lina, "Omar Nasser");
  const team = await lina.call(groups.create, { body: { name: "Checkout team" } });
  await lina.call(groups.add, { group: team.id, body: { kind: "user", id: omar.person.id } });
  await lina.call(projects.grant, {
    project,
    body: { principal: { kind: "group", id: team.id }, role: "developer" },
  });

  /** Written in the order in which the team would have written them. */
  const write = (environment: string, message: string, values: Record<string, string>) =>
    lina.call(secrets.write, {
      project,
      body: { environment, message, secrets: Object.entries(values).map(([name, value]) => ({ name, value })) },
    });
  const local = {
    CHECKOUT_V2: "on",
    DATABASE_URL: "postgres://shop@localhost/shop",
    MAIL_FROM: "hello@harborcoffee.example",
    MAPS_KEY: "maps-test",
    PAYMENT_KEY: "payments-test",
    PUBLIC_API: "http://localhost:4000",
    SEARCH_KEY: "search",
    SESSION_SECRET: "local-only",
    SMTP_URL: "smtp://localhost",
  };
  await write("dev", "First secrets", local);
  await write("staging", "Copy from development", {
    ...local,
    ...{ DATABASE_URL: "postgres://shop@staging/shop", PUBLIC_API: "https://staging.harborcoffee.example" },
    ...{ SESSION_SECRET: "staging-only", SMTP_URL: "smtp://mail.internal" },
  });
  const { CHECKOUT_V2, ...known } = local;
  await write("prod", "Launch", {
    ...known,
    ...{ DATABASE_URL: "postgres://shop@prod/shop", PUBLIC_API: "https://api.harborcoffee.example" },
    ...{ MAPS_KEY: "maps-live", PAYMENT_KEY: "payments-live", SESSION_SECRET: "prod-only" },
    SMTP_URL: "smtp://mail.internal",
  });

  // A month in which programs and people read them.
  const machine = async (name: string) => {
    const { id } = await lina.call(machines.create, { body: { name } });
    await lina.call(projects.grant, { project, body: { principal: { kind: "machine", id }, role: "viewer" } });
    return { kind: "machine", id, name };
  };
  const readers = [
    { ...(await machine("Shop server")), most: 46 },
    { ...(await machine("Deploy pipeline")), most: 22 },
    { ...(await machine("Night report")), most: 9 },
    { kind: "user", id: omar.person.id, name: "Omar Nasser", most: 7 },
    { kind: "user", id: lina.person.id, name: "Lina Haddad", most: 5 },
  ];
  for (const { kind, id, name, most } of readers)
    await hirz.database.system.execute(sql`
      insert into audit_events (id, org_id, at, project_id, actor_kind, actor_id, actor_name, action, outcome, target, request_id)
      select uuidv7(-(d * interval '1 day')), ${lina.organization.id}, now() - d * interval '1 day', ${projectId},
        ${kind}, ${id}, ${name}, 'secrets.list', 'allowed', 'prod:/', 'r'
      from generate_series(0, 29) d,
        lateral generate_series(1, (${most}::int * (0.55 + 0.012 * (29 - d) + 0.1 * (d * 5 % 3))
          * case when extract(isodow from now() - d * interval '1 day') in (5, 6) then 0.45 else 1 end)::int)`);
  await hirz.database.system.execute(sql`
    update secrets set updated_at = now() - interval '1 day' * (3 + (hashtext(name || environment_id) & 31)),
      last_read_at = case when name <> 'SEARCH_KEY' then now() - interval '1 minute' * (hashtext(name) & 255) end
    where project_id = ${projectId}`);
  await hirz.database.system.execute(sql`
    update secrets set updated_at = now() - interval '214 days'
    where project_id = ${projectId} and name in ('MAIL_FROM', 'SESSION_SECRET') and environment_id in
      (select id from environments where project_id = ${projectId} and slug = 'prod')`);

  // A change that waits for somebody else.
  await lina.call(policies.create, {
    project,
    body: {
      ...{ kind: "change", name: "Two pairs of eyes", environments: ["prod"] },
      steps: [{ approvers: [{ kind: "user", id: lina.person.id }], needed: 1 }],
    } as never,
  });
  const { request } = await omar.call(secrets.write, {
    project,
    body: {
      environment: "prod",
      message: "Turn on the new checkout",
      secrets: [
        { name: "CHECKOUT_V2", value: "on" },
        { name: "PUBLIC_API", value: "https://api-v2.harborcoffee.example" },
      ],
    },
  });

  // An agent that wants to give money back.
  const stripe = await lina.call(agentServices.create, {
    project,
    body: {
      ...{ name: "payments", kind: "http", ask: { methods: ["POST", "PUT", "PATCH", "DELETE"] } },
      settings: {
        hosts: ["api.payments.example"],
        credential: { type: "bearer", value: { environment: "prod", secret: "PAYMENT_KEY" } },
      },
    } as never,
  });
  await lina.call(bundles.create, {
    project,
    body: { name: "support", description: "Answers customers", services: [stripe.id] },
  });
  const proxy = await lina.call(proxies.create, { body: { name: "Office" } });
  await lina.call(broker.hello, {
    body: { proof: proxy.token, address: "http://10.0.0.7:4180", version: "0.1.0", fingerprint: "ab:cd" },
  });
  const session = await lina.call(agentSessions.start, {
    body: { project, bundle: "support", name: "Ticket helper", task: "Answer ticket 4711" },
  });
  const wish = await lina.call(broker.ask, {
    body: {
      ...{ proof: proxy.token, token: session.token, service: stripe.id },
      title: "POST api.payments.example/v1/refunds",
      request: {
        ...{ method: "POST", url: "https://api.payments.example/v1/refunds", bodyIsText: true },
        headers: [["content-type", "application/x-www-form-urlencoded"]] as [string, string][],
        body: "order=1042&amount=18950&reason=arrived_broken",
      },
    },
  });

  // A database that people open without its password.
  await ask(
    shop.url,
    `create role ${user} login password 'harbor-tide'`,
    "drop table orders",
    "create table orders (id int, customer text, item text, total numeric, placed date)",
    `insert into orders values
      (1041, 'Omar Haddad', 'Ethiopia Guji, 1 kg', 42.00, '2026-12-19'),
      (1042, 'Rana Khalil', 'Burr grinder', 189.50, '2026-12-20'),
      (1043, 'Yusuf Nasser', 'Colombia Huila, 250 g', 13.75, '2026-12-21'),
      (1044, 'ليلى المصري', 'Paper filters, 200', 9.90, '2026-12-21'),
      (1045, 'Sami Farouk', 'House blend, 1 kg', 36.00, '2026-12-22'),
      (1046, 'Huda Saleh', 'Kettle, 1 l', 74.25, '2026-12-23')`,
    `grant select on orders to ${user}`,
  );
  await lina.call(secrets.write, {
    project,
    body: { environment: "staging", path: "/", secrets: [{ name: "SHOP_DB_PASSWORD", value: "harbor-tide" }] },
  });
  await lina.call(accounts.create, {
    project,
    body: {
      ...{ name: "shop-db", kind: "postgresql", environment: "staging" },
      settings: {
        ...{ host: shop.host, port: shop.port, database: shop.database, tls: "off", username: user },
        password: { environment: "staging", path: "/", secret: "SHOP_DB_PASSWORD" },
      } as never,
    },
  });

  const views: Record<string, (page: Page) => Promise<unknown>> = {
    async secrets(page) {
      await page.goto(`/projects/${project}`);
      await page.getByRole("rowheader", { name: "PAYMENT_KEY" }).waitFor();
    },
    async insights(page) {
      await page.goto(`/projects/${project}/insights`);
      await page.getByText("Who reads most").waitFor();
    },
    async approval(page) {
      await page.goto(`/requests/${project}/${request}`);
      await page.getByRole("button", { name: "Show values" }).click();
      await page.getByText("+ on").waitFor();
    },
    async agent(page) {
      await page.goto(`/approvals/${wish.id}`);
      await page.getByText("arrived_broken").first().waitFor();
    },
    async database(page) {
      await page.goto(`/projects/${project}/accounts`);
      await page.getByRole("button", { name: "Connect to shop-db" }).click();
      const command = page.getByLabel("Command", { exact: true });
      await command.fill("select * from orders order by total desc");
      await command.press("Control+Enter");
      await page.getByRole("cell", { name: "Rana Khalil" }).waitFor();
    },
  };
  for (const theme of ["light", "dark"] as const)
    for (const [name, open] of Object.entries(views)) {
      const page = await hirz.open({
        // The first one is as wide as the page, the others stand in pairs and are seen at half the size.
        ...{
          as: lina,
          theme,
          viewport: name === "secrets" ? { width: 1200, height: 760 } : { width: 1024, height: 640 },
        },
        deviceScaleFactor: 2,
      });
      await open(page);
      await page.mouse.move(0, 0);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${folder}/${name}-${theme}.png` });
      await page.context().close();
    }
} finally {
  await hirz.stop();
  await shop.drop();
  await ask(shop.url.replace(shop.database, "postgres"), `drop role if exists ${user}`).catch(() => undefined);
}
process.exit();

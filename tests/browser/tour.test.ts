import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { testDatabaseUrl } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { gatewayInstances } from "@hirz/db";
import { sql } from "drizzle-orm";
import type { Page } from "playwright-core";
import { checkDecoys } from "../../apps/api/src/modules/decoys/engine";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { runSync } from "../../apps/api/src/modules/syncs/engine";
import {
  accessibilityProblems,
  formProblems,
  sidewaysScroll,
  type TestBrowser,
  testBrowser,
  windows,
} from "../support/browser";
import { ask, customer } from "../support/customer";
import { mobileFiles } from "../support/mobile";
import { join, owner } from "../support/server";
import { standIns } from "../support/services";
import { appleStandIn } from "../support/services/app-store-connect";
import { awsWithLog } from "../support/services/decoys";
import type { StandIn } from "../support/services/stand-in";

let hirz: TestBrowser;
let shop: Awaited<ReturnType<typeof customer>> & { accounts?: string[] };
let me: Awaited<ReturnType<typeof owner>>;
const pictures = process.env.PICTURES;
beforeAll(async () => {
  hirz = await testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, {
    body: { name: "Web shop", description: "The shop and its checkout" },
  });
  await me.call(contract.projects.create, { body: { name: "Mobile app" } });
  const project = "web-shop";
  await me.call(contract.secrets.createTag, { project, body: { name: "public" } });
  const base = {
    DATABASE_URL: "postgres://shop:local@db/shop",
    SESSION_SECRET: "0a1b2c",
    STRIPE_KEY: "sk_test_123",
    NEXT_PUBLIC_API: "https://api.example.com",
    CERTIFICATE: "line one\nline two",
  };
  const write = (environment: string, values: Record<string, string>, message: string, path = "/") =>
    me.call(contract.secrets.write, {
      project,
      body: {
        environment,
        path,
        message,
        secrets: Object.entries(values).map(([name, value]) => ({
          name,
          value,
          ...(name.startsWith("NEXT_PUBLIC") && { tags: ["public"] }),
        })),
      },
    });
  await write("dev", base, "First secrets");
  await write("staging", { ...base, STRIPE_KEY: "sk_test_456" }, "Copy from development");
  await write(
    "prod",
    {
      DATABASE_URL: "postgres://shop@prod/shop",
      STRIPE_KEY: "sk_live_1",
      NEXT_PUBLIC_API: base.NEXT_PUBLIC_API,
      SESSION_SECRET: "",
    },
    "Launch",
  );
  await write("dev", { SMTP_URL: "smtp://localhost" }, "Mail", "/mail");
  await write("prod", { STRIPE_KEY: "sk_live_2" }, "New key from Stripe");
  await me.call(contract.rules.create, {
    project,
    body: {
      name: "Live keys",
      environments: ["prod"],
      names: "STRIPE_*",
      rule: { prefix: "sk_live_" },
    },
  });
  const omar = await join(hirz, me, "Omar", "admin");
  await join(hirz, me, "سلمى");
  await me.call(contract.projects.grant, {
    project,
    body: {
      principal: { kind: "user", id: omar.person.id },
      role: "developer",
      reason: "On the checkout team",
    },
  });
  await me.call(contract.organizations.invite, { body: { email: "nour@example.com" } });
  await me.call(contract.tokens.create, { body: { name: "My laptop" } });
  await me.call(contract.agents.create, { body: { name: "Helper in the editor" } });
  await me.call(contract.agents.create, { body: { name: "Night report", changes: false, values: true } });
  const { client_id } = await (
    await me.fetch("/oauth/register", {
      method: "POST",
      body: { client_name: "Code helper", redirect_uris: ["http://127.0.0.1/back"] },
    })
  ).json();
  pages.connect = `/connect?${new URLSearchParams({ client_id, redirect_uri: "http://127.0.0.1:9999/back", response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256" })}`;
  await me.call(contract.shares.create, {
    body: { kind: "request", title: "The key of the bank" },
  });
  // After this a change to production waits for a yes.
  await mobile(project);
  await teams(omar, project);
  await services(project);
  await credentials(project);
  for (const body of [
    { name: "cards", kind: "aes-256-gcm", rotateDays: 90, description: "The last digits of cards" },
    { name: "releases", kind: "ed25519" },
  ] as const)
    await me.call(contract.keys.create, { project, body });
  await agents(project);
  await omar
    .call(contract.organizations.createRole, {
      body: { scope: "project", slug: "x", name: "x", rules: [] },
    })
    .catch(() => {});
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await shop?.drop();
  for (const name of shop?.accounts ?? []) await ask(testDatabaseUrl(), `drop role if exists ${name}`);
});

let apple: Awaited<ReturnType<typeof appleStandIn>>;
/** An app that both stores know, with one thing that ends soon, and a file among the other secrets. */
async function mobile(project: string) {
  const files = await mobileFiles();
  const team = "AB12CD34EF";
  apple = await appleStandIn(files, team);
  const place = { environment: "prod", path: "/shop-app" };
  const certificate = await files.certificate(team, 20, "local");
  const profiles = await Promise.all(
    ["com.harborcoffee.shop", "com.harborcoffee.shop.widget"].map((app) => files.profile(app, team, 200, certificate)),
  );
  await me.call(contract.mobile.android, { project, body: { ...place, make: { owner: "Harbor Coffee" } } });
  await me.call(contract.mobile.ios, {
    project,
    body: {
      ...{ ...place, certificate: certificate.file, password: "local", profiles: profiles.map(({ file }) => file) },
      ...{ storeKey: apple.key, storeIssuer: apple.issuer },
    },
  });
  // Somebody made a newer one elsewhere, and there is an extension that nobody named here.
  for (const { pem } of [certificate, await files.certificate(team, 300, "other")]) apple.certificate(pem);
  for (const app of ["com.harborcoffee.shop", "com.harborcoffee.shop.widget", "com.harborcoffee.driver"])
    apple.app(app);
  const { name, data } = await files.playAccount("robot@harbor.iam.gserviceaccount.com");
  await me.call(contract.secrets.write, {
    project,
    body: { environment: "prod", path: "/", secrets: [{ name: "GOOGLE_ACCOUNT", value: data, file: { name } }] },
  });
  await files.remove();
}

/** Connections, syncs, webhooks and events in the states that somebody meets them in. */
async function services(project: string) {
  const [github, heroku] = [await standIns.github!(), await standIns.heroku!()];
  hirz.road.use({ routes: { ...github.routes, ...heroku.routes } });
  const connect = ([kind, settings]: StandIn["connection"], name: string) =>
    me.call(contract.connections.create, { body: { kind, name, settings } });
  const [first, second] = [
    await connect(github.connection, "GitHub"),
    await connect(heroku.connection, "Shop at Heroku"),
  ];
  const sync = (name: string, kind: "github" | "heroku", connection: string, target: object) =>
    me.call(contract.syncs.create, { project, body: { name, kind, connection, environment: "dev", target } as never });
  const ready = await sync("Build secrets", "github", first.id, github.target);
  const broken = await sync("Heroku", "heroku", second.id, heroku.target);
  await sync("Preview", "github", first.id, { ...github.target, environment: "preview" });
  for (const { id } of [ready, broken]) {
    const plan = await me.call(contract.syncs.plan, { project, sync: id });
    await me.call(contract.syncs.start, { project, sync: id, body: { plan: plan.id } });
    await runSync(hirz.services, { id });
  }
  hirz.road.trouble = "denied";
  await runSync(hirz.services, { id: broken.id, check: true });
  hirz.road.trouble = "none";
  await me.call(contract.webhooks.create, {
    project,
    body: { kind: "slack", name: "Channel of the team", settings: { url: "https://hooks.slack.com/services/a/b" } },
  });
}

/** Gateways, rotations, dynamic secrets with a lease in use, and a decoy that somebody tried. */
async function credentials(project: string) {
  shop = await customer();
  const aws = awsWithLog();
  hirz.road.use(aws);
  const office = await me.call(contract.gateways.create, { body: { name: "Office in Tripoli" } });
  await me.call(contract.gateways.create, { body: { name: "New warehouse" } });
  for (const name of ["rack-1", "rack-2"])
    await me.call(contract.gateways.hello, {
      body: { token: office.token, name, version: "0.1.0", publicKey: btoa(name.padEnd(32)), connected: true },
    });
  await hirz.database.system.update(gatewayInstances).set({ relay: "http://here" });
  const [database, cloud] = [
    await me.call(contract.connections.create, {
      body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
    }),
    await me.call(contract.connections.create, {
      body: { kind: aws.connection[0], name: "AWS", settings: aws.connection[1] },
    }),
  ];
  const place = { environment: "prod", path: "/database" };
  await me.call(contract.folders.create, { project, body: { environment: "prod", path: "/database" } });
  const accounts = [1, 2].map((number) => `${shop.database}_${number}`);
  for (const name of accounts) await ask(shop.url, `create role ${name} login password 'x'`);
  shop.accounts = accounts;
  const rotation = (name: string, names: string[], prefix: string) =>
    me.call(contract.rotations.create, {
      project,
      body: {
        ...{ name, kind: "postgres-credentials", connection: database.id, ...place, days: 30 },
        ...{ settings: { accounts: names }, names: { username: `${prefix}_USER`, password: `${prefix}_PASSWORD` } },
      },
    });
  const good = await rotation("Shop API", accounts, "SHOP");
  await runRotation(hirz.services, { id: good.id });
  const bad = await rotation("Reports", ["nobody_there"], "REPORTS");
  await runRotation(hirz.services, { id: bad.id });
  const dynamic = await me.call(contract.dynamic.create, {
    project,
    body: { name: "orders", kind: "postgresql", connection: database.id, environment: "prod", settings: {} },
  });
  await me.call(contract.dynamic.create, {
    project,
    body: { name: "servers", kind: "ssh", environment: "prod", settings: { users: ["deploy"] } },
  });
  await me.call(contract.dynamic.lease, { project, dynamic: dynamic.id, body: { seconds: 1800 } });
  await me.call(contract.folders.create, { project, body: { environment: "dev", path: "/old" } });
  const decoy = await me.call(contract.decoys.create, {
    project,
    body: { name: "Old backup key", kind: "aws-iam", connection: cloud.id, environment: "dev", path: "/old" },
  });
  const { items } = await me.call(contract.secrets.list, {
    project,
    query: { environment: "dev", path: "/old", reveal: "true" },
  });
  const key = items.find(({ name }) => name === "AWS_ACCESS_KEY_ID")!.value!;
  aws.use(key, "eu-west-1", "203.0.113.7", Date.now() + 1000)();
  await checkDecoys(hirz.services, { id: decoy.id });
}

/** Groups, machines, approvals, sign-in and what somebody read over a month. */
async function teams(omar: Awaited<ReturnType<typeof join>>, project: string) {
  const group = await me.call(contract.groups.create, { body: { name: "Checkout team", role: "member" } });
  await me.call(contract.groups.add, { group: group.id, body: { kind: "user", id: omar.person.id } });
  const machine = await me.call(contract.machines.create, { body: { name: "Deploy pipeline" } });
  await me.call(contract.machines.create, { body: { name: "Shop API" } });
  pages.machine = `/machines/${machine.id}`;
  const set = (kind: string, settings: object) =>
    me.call(contract.machines.setMethod, { machine: machine.id, kind, body: { settings } as never });
  await set("universal", {});
  await set("oidc", {
    issuer: "https://token.actions.githubusercontent.com",
    audiences: ["https://hirz.example.com"],
    subjects: ["repo:acme/shop:ref:refs/heads/main"],
  });
  await me.call(contract.machines.createClientSecret, { machine: machine.id, body: { name: "Runner 1" } } as never);
  await me.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "machine", id: machine.id }, role: "viewer" },
  });
  await me.call(contract.machineTemplates.create, {
    body: {
      kind: "kubernetes",
      name: "Production cluster",
      settings: { host: "https://cluster.example.com:6443", namespaces: ["shop"], names: ["api"] },
    },
  });
  for (const kind of ["change", "access"] as const)
    await me.call(contract.policies.create, {
      project,
      body: {
        kind,
        name: kind === "change" ? "Two pairs of eyes" : "On call",
        environments: ["prod"],
        steps: [{ approvers: [{ kind: "group", id: group.id }], needed: 1 }],
        breakGlass: true,
      } as never,
    });
  await me.call(contract.secrets.write, {
    project,
    body: {
      environment: "prod",
      message: "Turn on the new checkout",
      secrets: [
        { name: "CHECKOUT_V2", value: "on" },
        { name: "STRIPE_KEY", value: "sk_live_3" },
      ],
    },
  });
  await me.call(contract.requests.ask, {
    project,
    body: { environment: "prod", actions: ["secrets.read"], hours: 8, reason: "The shop is slow since noon" } as never,
  });
  const { items } = await me.call(contract.requests.list, {});
  pages.change = `/requests/${project}/${items.find((r) => r.kind === "change")!.id}`;
  pages["access-request"] = `/requests/${project}/${items.find((r) => r.kind === "access")!.id}`;
  await me.call(contract.signIn.create, {
    body: {
      kind: "oidc",
      name: "Company account",
      settings: { issuer: "https://login.example.com", clientId: "hirz", clientSecret: "s3cret" },
      groups: [{ from: "checkout", group: group.id }],
    },
  });
  await me.call(contract.signIn.addDomain, { body: { domain: "shop.example" } });
  await me.call(contract.directories.create, { body: { kind: "scim", name: "People directory" } });
  await me.call(contract.audit.createStream, {
    body: { kind: "splunk", name: "Security team", settings: { url: "https://splunk.example.com:8088", token: "t" } },
  });
  await me.call(contract.templates.create, { body: { name: "Web service", project } });
  const program = await me.call(contract.oauthApps.create, {
    body: {
      name: "Release board",
      redirectUris: ["https://board.example.com/back"],
      scopes: ["secrets.list", "secrets.read"],
    },
  });
  pages["connect-program"] =
    `/connect?${new URLSearchParams({ client_id: program.id, redirect_uri: "https://board.example.com/back", response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256" })}`;
  const { id } = await me.call(contract.projects.get, { project });
  await hirz.database.system.execute(sql`
    insert into audit_events (id, org_id, at, project_id, actor_kind, actor_id, actor_name, action, outcome, target, request_id)
    select uuidv7(-(d * interval '1 day')), ${me.organization.id}, now() - d * interval '1 day', ${id}, 'machine', ${machine.id}, 'Deploy pipeline', 'secrets.list', 'allowed', 'prod:/', 'r'
    from generate_series(1, 29) d, generate_series(1, 4 + (d * 7) % 23)`);
  await hirz.database.system.execute(
    sql`update secrets set updated_at = now() - interval '200 days' where project_id = ${id} and name = 'SESSION_SECRET'`,
  );
}

/** Agents that reach something, one of them waiting for a yes. */
async function agents(project: string) {
  const { agentServices, bundles, skills, agentSessions, proxies, broker } = contract;
  const value = { environment: "prod", secret: "STRIPE_KEY" };
  const service = (name: string, kind: "http" | "postgresql", settings: object, ask: object | null = null) =>
    me.call(agentServices.create, { project, body: { name, kind, settings, ask } as never });
  const writes = { methods: ["POST", "PUT", "PATCH", "DELETE"] };
  const stripe = await service(
    "stripe",
    "http",
    { hosts: ["api.stripe.com"], credential: { type: "bearer", value } },
    writes,
  );
  const orders = await service("orders", "postgresql", {
    ...{ host: "db.internal", database: "shop", username: "agent", password: { dynamic: "orders", part: "password" } },
  });
  const skill = await me.call(skills.create, {
    project,
    body: { name: "refunds", description: "A customer wants their money back", text: "Look at the order first." },
  });
  const body = { services: [stripe.id, orders.id], skills: [skill.id] };
  await me.call(bundles.create, { project, body: { name: "support", description: "Answers customers", ...body } });
  await me.call(bundles.create, { project, body: { name: "reports", services: [orders.id], elsewhere: "open" } });
  const office = await me.call(proxies.create, { body: { name: "Office" } });
  const hello = { address: "http://10.0.0.7:4180", version: "0.1.0", fingerprint: "ab:cd" };
  await me.call(broker.hello, { body: { proof: office.token, ...hello } });
  const start = (bundle: string, name: string, task: string) =>
    me.call(agentSessions.start, { body: { project, bundle, name, task } });
  const session = await start("support", "Ticket helper", "Answer ticket 4711");
  await start("reports", "Night report", "Numbers of yesterday");
  const request = {
    ...{ method: "POST", url: "https://api.stripe.com/v1/refunds", bodyIsText: true },
    ...{ headers: [["content-type", "application/x-www-form-urlencoded"]] as [string, string][] },
    body: "payment_intent=pi_3QK2&amount=2500&reason=requested_by_customer",
  };
  const asked = await me.call(broker.ask, {
    body: {
      ...{ proof: office.token, token: session.token, service: stripe.id, title: "POST api.stripe.com/v1/refunds" },
      request,
    },
  });
  pages.approval = `/approvals/${asked.id}`;
}

const pages: Record<string, string> = {
  projects: "/",
  matrix: "/projects/web-shop",
  environment: "/projects/web-shop?environment=prod",
  history: "/projects/web-shop/history",
  access: "/projects/web-shop/access",
  policies: "/projects/web-shop/access?view=policies",
  mobile: "/projects/web-shop/mobile?environment=prod",
  "mobile-empty": "/projects/web-shop/mobile?environment=dev",
  syncs: "/projects/web-shop/syncs",
  rotations: "/projects/web-shop/rotations",
  dynamic: "/projects/web-shop/dynamic",
  keys: "/projects/web-shop/keys",
  decoys: "/projects/web-shop/decoys",
  events: "/projects/web-shop/events",
  webhooks: "/projects/web-shop/events?view=webhooks",
  connections: "/connections",
  gateways: "/gateways",
  migrate: "/migrate",
  insights: "/projects/web-shop/insights",
  "project-settings": "/projects/web-shop/settings",
  requests: "/requests",
  people: "/people",
  groups: "/people?view=groups",
  machines: "/machines",
  "shared-settings": "/machines?view=shared",
  shares: "/shares",
  agents: "/agents",
  "agents-asks": "/agents?view=asks",
  "agents-connected": "/agents?view=connected",
  "agents-proxies": "/agents?view=proxies",
  "project-agents": "/projects/web-shop/agents",
  "project-agent-services": "/projects/web-shop/agents?view=services",
  "project-agent-skills": "/projects/web-shop/agents?view=skills",
  audit: "/audit",
  streams: "/audit?view=streams",
  settings: "/settings",
  "settings-sign-in": "/settings?view=signIn",
  "settings-templates": "/settings?view=templates",
  "settings-programs": "/settings?view=programs",
  account: "/account",
  device: "/device",
  connect: "/connect?",
  server: "/server",
  "server-organizations": "/server/organizations",
  "server-people": "/server/people",
  "server-log": "/server/log",
};
const outside: Record<string, string> = {
  "sign-in": "/sign-in",
  "sign-up": "/sign-up",
  directory: "/sign-in/directory?connection=x",
  forgot: "/forgot-password",
  shared: "/s/00000000-0000-4000-8000-000000000000#x",
};
/** The dark ones are seen in advanced mode, so every screen is checked in both. */
const looks = [
  { name: "en-light", language: "en", theme: "light" },
  { name: "en-dark", language: "en", theme: "dark", advanced: true },
  { name: "ar-light", language: "ar", theme: "light" },
  { name: "ar-dark", language: "ar", theme: "dark", advanced: true },
] as const;

for (const look of looks) {
  test(`every screen is readable, fits a phone and has no accessibility problem: ${look.name}`, async () => {
    const found: Record<string, unknown> = {};
    const sharp = pictures ? { deviceScaleFactor: 2 } : {};
    const visits = [
      ...Object.entries(pages).map(([name, path]) => ({ name, path, as: me })),
      ...Object.entries(outside).map(([name, path]) => ({ name, path })),
    ];
    // Most of a visit is waiting for the page to be quiet, so a few go on side by side.
    const visitor = async () => {
      for (let visit = visits.shift(); visit; visit = visits.shift()) {
        const { name, path, ...who } = visit;
        const tab = await hirz.open({ ...who, ...look, ...sharp });
        for (const [size, width] of [
          ["wide", 1280],
          ["phone", 375],
        ] as const) {
          await tab.setViewportSize({ width, height: 800 });
          if (size === "wide") await tab.goto(path);
          await tab.locator("h1").first().waitFor();
          await tab.waitForLoadState("networkidle");
          await tab.waitForFunction(() => !document.querySelector(".animate-pulse"));
          if (pictures) {
            mkdirSync(pictures, { recursive: true });
            await tab.screenshot({ path: `${pictures}/${name}-${look.name}-${size}.png` });
          }
          const problems = await accessibilityProblems(tab);
          const sideways = await sidewaysScroll(tab);
          if (problems.length || sideways > 0) found[`${name} ${size}`] = { problems, sideways };
        }
        await tab.context().close();
      }
    };
    await Promise.all([visitor(), visitor(), visitor()]);
    expect(found).toEqual({});
    expect(hirz.problems.splice(0)).toEqual([]);
  }, 400_000);
}

/** Everything that a button or a menu of a page opens, one after the other. */
async function* opened(tab: Page, path: string) {
  const dialog = tab.locator(windows).last();
  const isOpen = () =>
    dialog.waitFor({ timeout: 700 }).then(
      () => true,
      () => false,
    );
  const start = async () => {
    await tab.goto(path);
    await tab.locator("h1").first().waitFor();
    await tab.waitForLoadState("networkidle");
  };
  const close = async () => {
    for (let i = 0; i < 4 && (await dialog.count()); i++) {
      await tab.keyboard.press("Escape");
      await tab.waitForTimeout(250);
    }
    if ((await dialog.count()) || new URL(tab.url()).pathname + new URL(tab.url()).search !== path) await start();
  };
  await start();
  const buttons = tab.locator("main button:visible:not([disabled]):not([role=tab]):not([role=combobox])");
  const done = new Set<string>();
  for (let i = 0; i < Math.min(await buttons.count(), 60); i++) {
    const button = buttons.nth(i);
    const name = await button.evaluate((e) => (e.getAttribute("aria-label") || e.textContent || "").trim());
    const kind = name.replace(/[A-Z0-9_]{4,}|\d+/g, "#");
    if (done.has(kind)) continue;
    done.add(kind);
    await button.click({ timeout: 2000 }).catch(() => undefined);
    const items = tab.getByRole("menuitem");
    if (await items.count()) {
      const names = await items.allInnerTexts();
      for (const [j, item] of names.entries()) {
        if (!(await items.count())) await button.click({ timeout: 2000 }).catch(() => undefined);
        await items
          .nth(j)
          .click({ timeout: 2000 })
          .catch(() => undefined);
        if (await isOpen()) yield `${name} › ${item}`;
        await close();
      }
      continue;
    }
    if (!(await isOpen())) {
      await close();
      continue;
    }
    yield name;
    const tiles = dialog.locator("ul button:has(.line-clamp-2)");
    const count = await tiles.count();
    // There are hundreds of kinds and they share their fields, so some of them are enough, unless pictures are taken.
    for (let j = 0; j < count; j += pictures ? 1 : 9) {
      if (!(await tiles.count())) {
        await close();
        await button.click();
        await tiles.first().waitFor();
      }
      const tile = (await tiles.nth(j).innerText()).split("\n")[0];
      await tiles.nth(j).click();
      await tab.waitForTimeout(150);
      yield `${name} › ${tile}`;
    }
    await close();
  }
}

for (const look of [looks[1], looks[2]])
  test(`every form that can be opened is in order: ${look.name}`, async () => {
    const found: Record<string, string[]> = {};
    let forms = 0;
    const visits = Object.entries(pages).filter(([name]) => name !== "device" && name !== "connect");
    // Some buttons try something out. What they ask for stays on this machine.
    const nobody = () => Response.json({ message: "Nobody is here" }, { status: 404 });
    hirz.road.routes = new Proxy(
      {},
      { get: (_, host) => (host === "api.appstoreconnect.apple.com" ? apple.route : nobody) },
    );
    const visitor = async () => {
      for (let visit = visits.shift(); visit; visit = visits.shift()) {
        const [name, path] = visit;
        const tab = await hirz.open({ as: me, ...look });
        for await (const form of opened(tab, path)) {
          forms++;
          await tab.waitForTimeout(260);
          const problems = await formProblems(tab);
          if (pictures) {
            const file = `${name} ${form}`.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 90);
            await tab.screenshot({ path: `${pictures}/form-${look.name}-${file}.jpg`, type: "jpeg", quality: 60 });
          }
          if (problems.length) found[`${name}: ${form}`] = problems;
        }
        await tab.context().close();
      }
    };
    await Promise.all([visitor(), visitor(), visitor(), visitor()]);
    console.info(`${look.name}: ${forms} forms`);
    expect(forms).toBeGreaterThan(80);
    expect(found).toEqual({});
  }, 600_000);

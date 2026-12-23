import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { isInside } from "@hirz/tunnel/network";
import { sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { start } from "../../apps/api/src/services";
import { commandLine, until } from "../support/cli";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
type Person = Awaited<ReturnType<typeof join>>;
let [dev, first, second, third]: Person[] = [];
const { policies, requests, secrets, projects, groups, organizations } = contract;
let count = 0;

/** A new project where `dev` may write, and nobody has access to production alone. */
async function project(who: Person[] = [dev!]) {
  const { slug } = await boss.call(projects.create, { body: { name: `Shop ${++count}` } });
  for (const person of who)
    await boss.call(projects.grant, {
      project: slug,
      body: { principal: { kind: "user", id: person.person.id }, role: "developer" },
    });
  for (const person of [first!, second!, third!])
    await boss.call(projects.grant, {
      project: slug,
      body: { principal: { kind: "user", id: person.person.id }, role: "viewer" },
    });
  return slug;
}
const user = (person: Person) => ({ kind: "user" as const, id: person.person.id });
const at = { environment: "prod", path: "/" };
const code = async (work: Promise<unknown>) => (await refused(work)).code;

beforeAll(async () => {
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  boss = await owner(server, "Boss");
  dev = await join(server, boss, "Dev");
  first = await join(server, boss, "First");
  second = await join(server, boss, "Second");
  third = await join(server, boss, "Third");
}, 60_000);
afterAll(() => server.stop());

const ask = (who: Person, slug: string, more = {}) =>
  who.call(requests.ask, {
    project: slug,
    body: { environment: "prod", path: "/", actions: ["secrets.write"], hours: 2, reason: "Fix the checkout", ...more },
  });
const review = (who: Person, slug: string, request: string, decision: "approve" | "refuse" = "approve") =>
  who.call(requests.review, { project: slug, request, body: { decision } });

test("approvals in the wrong order, by the wrong person or by the requester are refused", async () => {
  const slug = await project();
  const crew = await boss.call(groups.create, { body: { name: "Security" } });
  await boss.call(groups.add, { group: crew.id, body: user(second!) });
  await boss.call(policies.create, {
    project: slug,
    body: {
      kind: "access",
      name: "Production",
      environments: ["prod"],
      steps: [
        { approvers: [user(first!), user(dev!)], needed: 1 },
        { approvers: [{ kind: "group", id: crew.id }], needed: 1 },
      ],
      maxHours: 4,
    },
  });
  expect(await code(ask(dev!, slug, { hours: 5 }))).toBe("invalid_request");
  const { id } = await ask(dev!, slug);
  // The requester is in the first step, and it still is not theirs to decide.
  expect(await code(review(dev!, slug, id))).toBe("not_allowed");
  expect(await code(review(second!, slug, id))).toBe("not_allowed");
  expect(await code(review(third!, slug, id))).toBe("not_found");
  expect((await review(first!, slug, id)).step).toBe(1);
  expect(await code(review(first!, slug, id))).toBe("not_allowed");
  // An agent of an approver does not approve.
  const { token } = await second!.call(contract.agents.create, { body: { name: "Helper" } });
  const agent = server.client();
  agent.token = token;
  expect(await code(agent.call(requests.review, { project: slug, request: id, body: { decision: "approve" } }))).toBe(
    "not_allowed",
  );
  expect((await review(second!, slug, id)).status).toBe("approved");
  expect(await code(review(second!, slug, id))).toBe("conflict");
  const { items } = await boss.call(projects.access, { project: slug });
  const grant = items.find((g) => g.reason === "Fix the checkout")!;
  expect(grant.principal.name).toBe("Dev");
  expect(Date.parse(grant.expiresAt!) - Date.now()).toBeLessThanOrEqual(2 * 3_600_000);
  // Refused stays refused.
  const next = await ask(dev!, slug);
  expect((await review(first!, slug, next.id, "refuse")).status).toBe("refused");
  expect(await code(review(second!, slug, next.id))).toBe("conflict");
});

test("two approvals at the same instant grant once, and count once each", async () => {
  const slug = await project();
  await boss.call(policies.create, {
    project: slug,
    body: {
      kind: "access",
      name: "Two",
      environments: ["prod"],
      steps: [{ approvers: [first!, second!, third!].map(user), needed: 2 }],
    },
  });
  for (let round = 0; round < 5; round++) {
    const { id } = await ask(dev!, slug);
    const answers = await Promise.allSettled([first!, second!, third!, first!].map((who) => review(who, slug, id)));
    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(2);
    const { rows } = await server.database.system.execute<{ grants: number; reviews: number }>(sql`
      select (select count(*)::int from grants where request_id = ${id}) as grants, (select count(*)::int from reviews where request_id = ${id}) as reviews`);
    expect(rows[0]).toEqual({ grants: 1, reviews: 2 });
  }
});

test("no route, import, CLI command or agent writes to a protected path without an approved request", async () => {
  const slug = await project();
  const call = <T>(work: Promise<T>) => work.catch((error) => error.code as string);
  const write = (body: object) => boss.call(secrets.write, { project: slug, body: body as never });
  await boss.call(contract.folders.create, { project: slug, body: { environment: "prod", path: "/api" } });
  await boss.call(contract.folders.create, { project: slug, body: { environment: "dev", path: "/api" } });
  await boss.call(secrets.createTag, { project: slug, body: { name: "t" } });
  await write({
    ...at,
    secrets: [
      { name: "KEY", value: "first value" },
      { name: "TAGGED", value: "tagged value", tags: ["t"] },
    ],
  });
  await write({ ...at, secrets: [{ name: "KEY", value: "second value" }] });
  await write({ environment: "prod", path: "/api", secrets: [{ name: "DEEP", value: "deep value" }] });
  await write({ environment: "dev", path: "/", secrets: [{ name: "KEY", value: "value of dev" }] });
  await boss.call(policies.create, {
    project: slug,
    body: { kind: "change", name: "Guard", environments: ["prod"], steps: [{ approvers: [user(first!)], needed: 1 }] },
  });
  const state = async () => {
    const { rows } = await server.database.system.execute(sql`
      select s.id, s.name, s.version, s.tags, s.folder_id, s.deleted_at, f.path, f.deleted_at as gone, e.slug,
        (select count(*)::int from commits c where c.environment_id = e.id) as commits,
        (select count(*)::int from imports i where i.environment_id = e.id) as imports
      from secrets s join folders f on f.id = s.folder_id join environments e on e.id = s.environment_id join projects p on p.id = e.project_id
      where p.slug = ${slug} and e.position = 2 order by s.id`);
    return JSON.stringify(rows);
  };
  const before = await state();
  const { items: list } = await boss.call(secrets.commits, { project: slug, query: { environment: "prod" } });
  const p = { project: slug };
  const secret = { name: "KEY", value: "by the back door" };
  // Every route of the contract that changes something in a project, tried by the owner, who may do anything.
  const attempts: Record<string, () => Promise<unknown>> = {
    "secrets.write": () => write({ ...at, secrets: [secret] }),
    "secrets.delete": () => boss.call(secrets.delete, { ...p, body: { ...at, names: ["KEY"] } }),
    "secrets.move": () =>
      boss.call(secrets.move, { ...p, body: { ...at, names: ["KEY"], to: { environment: "dev", path: "/api" } } }),
    "secrets.move in": () =>
      boss.call(secrets.move, {
        ...p,
        body: { environment: "dev", path: "/", names: ["KEY"], to: { environment: "prod", path: "/api" } },
      }),
    "secrets.restore": () => boss.call(secrets.restore, { ...p, name: "KEY", body: { ...at, version: 1 } }),
    "secrets.rollback": () => boss.call(secrets.rollback, { ...p, commit: list.at(-1)!.id, body: { apply: true } }),
    "folders.move": () =>
      boss.call(contract.folders.move, { ...p, body: { environment: "prod", path: "/api", to: "/other" } }),
    "folders.delete": () => boss.call(contract.folders.delete, { ...p, body: { environment: "prod", path: "/api" } }),
    "folders.replicate": () =>
      boss.call(contract.folders.replicate, {
        ...p,
        body: { from: "dev", path: "/", to: ["prod"], overwrite: true, apply: true } as never,
      }),
    "folders.setImports": () =>
      boss.call(contract.folders.setImports, {
        ...p,
        body: { environment: "prod", path: "/", imports: [{ environment: "dev", path: "/" }] },
      }),
    "mobile.android": () =>
      boss.call(contract.mobile.android, { ...p, body: { ...at, make: { owner: "Harbor Coffee" } } }),
    "mobile.ios": () => boss.call(contract.mobile.ios, { ...p, body: { ...at, storeIssuer: "by the back door" } }),
    "projects.updateEnvironment": () =>
      boss.call(projects.updateEnvironment, { ...p, environment: "prod", body: { slug: "elsewhere" } }),
    "projects.deleteEnvironment": () => boss.call(projects.deleteEnvironment, { ...p, environment: "prod" }),
  };
  /** What changes a project without touching a secret or where it is. A new route has to be put on one of the two lists. */
  const harmless = [
    "projects.update",
    "projects.delete",
    "projects.restore",
    "projects.rotateKey",
    "projects.createEnvironment",
    "projects.grant",
    "projects.revoke",
    "folders.create",
    "secrets.search",
    // It looks into a file that somebody sends, and keeps nothing.
    "mobile.check",
    // The first one only looks. What the second gets from Apple ends in a request, which mobile-apple tests.
    ...["applePlan", "apple"].map((name) => `mobile.${name}`),
    "secrets.createTag",
    "secrets.deleteTag",
    "rules.create",
    "rules.delete",
    ...["policies.create", "policies.update", "policies.delete"],
    ...["requests.ask", "requests.review", "requests.breakGlass", "requests.cancel"],
    // They send secrets away and change none here. The one that brings some in has its own test in sync-core.
    ...["create", "update", "plan", "start", "run", "delete", "choices", "bring"].map((name) => `syncs.${name}`),
    // What they give out is in no secret.
    ...["create", "update", "delete", "lease", "renew", "end", "choices"].map((name) => `dynamic.${name}`),
    // Making one, or giving it another connection, has its own test in rotation-core. The rest changes when, not what.
    ...["create", "update", "rotate", "delete", "choices"].map((name) => `rotations.${name}`),
    // Planting one has its own test in decoys. Deleting one takes away only what it planted itself.
    ...["create", "delete"].map((name) => `decoys.${name}`),
    ...["create", "update", "test", "renewKey", "replay", "delete"].map((name) => `webhooks.${name}`),
    // They say what an agent may use. What it uses is in no secret of theirs.
    ...["create", "update", "check", "delete"].map((name) => `agentServices.${name}`),
    // An encryption key belongs to the project and to no folder. What it encrypts is not stored here.
    ...["create", "update", "delete", "restore", "rotate", "version", "export"].map((name) => `keys.${name}`),
    // Asking is what waits for a yes. Its own test is in code-signing.
    ...["askToSign", "endPermit", "certificateRequest"].map((name) => `keys.${name}`),
    ...["create", "renew", "delete"].map((name) => `kmip.${name}`),
    // Neither do authorities and certificates. Who has to say yes to one is a rule of its own (certificate-policies).
    ...["start", "create", "import", "connect", "choices", "install", "renew", "update", "revoke", "delete"].map(
      (name) => `authorities.${name}`,
    ),
    ...["create", "update", "delete"].map((name) => `certificateProfiles.${name}`),
    ...["create", "delete"].map((name) => `certificateClients.${name}`),
    ...["create", "update", "run", "delete"].map((name) => `certificateSearches.${name}`),
    ...["create", "update", "run", "delete", "look", "choices"].map((name) => `certificateDeliveries.${name}`),
    ...["create", "import", "renew", "update", "revoke", "files", "delete"].map((name) => `certificates.${name}`),
    // A repository is only read, and a finding changes no secret. The secret itself has its rules.
    ...["add", "look", "remove"].map((name) => `repositories.${name}`),
    ...["close", "reopen"].map((name) => `leaks.${name}`),
    // A session uses a secret and changes none. Which rotation may change one afterwards has its own rules.
    ...["create", "update", "check", "delete"].map((name) => `accounts.${name}`),
    ...["create", "update", "delete"].map((name) => `accountTemplates.${name}`),
    ...["start", "run", "credential", "end"].map((name) => `accountSessions.${name}`),
    ...["create", "run", "delete"].map((name) => `accountSearches.${name}`),
    ...[
      "encrypt",
      "decrypt",
      "reencrypt",
      "dataKey",
      "sign",
      "verify",
      "mac",
      "verifyMac",
      "encapsulate",
      "decapsulate",
    ].map((name) => `keys.${name}`),
    ...["skills", "bundles"].flatMap((group) => ["create", "update", "delete"].map((name) => `${group}.${name}`)),
  ];
  const unknown = [...server.api.entries.values()]
    .filter(
      ({ id, route }) =>
        route.method !== "GET" && route.path.includes("{project}") && !attempts[id] && !harmless.includes(id),
    )
    .map(({ id }) => id);
  expect(unknown).toEqual([]);
  const outcomes: Record<string, unknown> = {};
  for (const [name, attempt] of Object.entries(attempts)) {
    const answer = (await call(attempt() as Promise<any>)) as any;
    outcomes[name] = answer?.request ? "asked" : answer;
    expect([name, await state()]).toEqual([name, before]);
  }
  for (const [name, outcome] of Object.entries(outcomes))
    if (outcome !== "asked" && outcome !== "approval_needed")
      expect([name, JSON.stringify(outcome)]).toEqual([name, expect.stringMatching(/request/)]);

  // The command line and an agent end in a request too.
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop" } });
  const cli = commandLine(server.url);
  expect((await cli.run(["login", "--token-stdin"], token)).code).toBe(0);
  await cli.json(["link", slug, "--environment", "prod"]);
  await cli.run(["set", "KEY=from the terminal"]);
  await Bun.write(`${cli.folder}/new.env`, "KEY=from a file\nMORE=from a file\n");
  await cli.run(["import", "new.env", "--yes"]);
  const { token: agentToken } = await boss.call(contract.agents.create, { body: { name: "Helper" } });
  const agent = server.client();
  agent.token = agentToken;
  await call(agent.call(secrets.write, { ...p, body: { ...at, secrets: [secret] } }));
  expect(await state()).toBe(before);
  const { items: open } = await first!.call(requests.list, { query: { project: slug } });
  expect(open.length).toBeGreaterThanOrEqual(5);
  expect(open.every((r) => r.kind === "change" && r.mayReview)).toBe(true);
}, 60_000);

test("what is merged is exactly what was approved, even if the target changed meanwhile", async () => {
  const slug = await project();
  const p = { project: slug };
  const write = (who: Person, value: string, name = "KEY") =>
    who.call(secrets.write, { ...p, body: { ...at, message: "Change", secrets: [{ name, value }] } });
  const read = async (name = "KEY") =>
    (await boss.call(secrets.get, { ...p, name, query: { ...at, reveal: true } })).value;
  const guard = () =>
    boss.call(policies.create, {
      ...p,
      body: {
        kind: "change",
        name: "Guard",
        environments: ["prod"],
        steps: [{ approvers: [user(first!)], needed: 1 }],
      },
    });
  await write(dev!, "the old value");
  let policy = await guard();
  const good = (await write(dev!, "the approved value")).request!;
  // The reviewer sees both values, and only when asking for them.
  const closed = await first!.call(requests.get, { ...p, request: good });
  expect(closed.changes[0]).toMatchObject({ name: "KEY", kind: "update", before: null, after: null });
  const shown = await first!.call(requests.get, { ...p, request: good, query: { reveal: true } });
  expect(shown.changes[0]).toMatchObject({
    before: "the old value",
    after: "the approved value",
    changedMeanwhile: false,
  });
  expect((await review(first!, slug, good)).status).toBe("merged");
  expect(await read()).toBe("the approved value");
  // It is in now, and the page still says what it replaced.
  const seen = async (who: Person, request: string) =>
    (await who.call(requests.get, { ...p, request, query: { reveal: true } })).changes[0]!;
  expect(await seen(first!, good)).toMatchObject({ before: "the old value", after: "the approved value" });
  const { items } = await boss.call(secrets.commits, { ...p, query: { environment: "prod" } });
  expect(items[0]!.actor).toMatchObject(typeof items[0]!.actor === "string" ? {} : { name: "Dev" });

  // Somebody else changes the same secret while the request waits.
  const late = (await write(dev!, "approved too late")).request!;
  const beside = (await write(dev!, "beside", "OTHER")).request!;
  await boss.call(policies.delete, { ...p, policy: policy.id });
  await write(boss as never, "changed meanwhile");
  policy = await guard();
  expect((await first!.call(requests.get, { ...p, request: late })).changes[0]!.changedMeanwhile).toBe(true);
  expect((await review(first!, slug, late)).status).toBe("outdated");
  expect(await read()).toBe("changed meanwhile");
  // A change that does not collide is still fine.
  expect((await review(first!, slug, beside)).status).toBe("merged");
  expect(await read("OTHER")).toBe("beside");
  expect(await seen(first!, beside)).toMatchObject({ kind: "create", before: null, after: "beside" });
  expect(await seen(first!, late)).toMatchObject({ before: "the approved value", after: "approved too late" });

  // Somebody who lost the right to write meanwhile does not get their change in.
  const gone = (await write(dev!, "from the past")).request!;
  const { items: held } = await boss.call(projects.access, p);
  await boss.call(projects.revoke, { ...p, grant: held.find((g) => g.principal.name === "Dev")!.id });
  expect((await review(first!, slug, gone)).status).toBe("refused");
  expect(await read()).toBe("changed meanwhile");
  void policy;
});

test("in an emergency the requester goes on alone, only where the policy allows it, and everybody hears about it", async () => {
  const slug = await project();
  const p = { project: slug };
  const { id: policy } = await boss.call(policies.create, {
    ...p,
    body: {
      kind: "access",
      name: "Glass",
      environments: ["prod"],
      steps: [{ approvers: [user(first!), user(second!)], needed: 1 }],
    },
  });
  const { id } = await ask(dev!, slug);
  const smash = (who: Person) =>
    who.call(requests.breakGlass, { ...p, request: id, body: { reason: "The shop is down for everybody" } });
  expect(await code(smash(dev!))).toBe("not_allowed");
  await boss.call(policies.update, { ...p, policy, body: { breakGlass: true } });
  expect(await code(smash(first!))).toBe("not_allowed");
  expect(await smash(dev!)).toMatchObject({ status: "approved", brokeGlass: true });
  const { rows } = await server.database.system.execute<{ to: string }>(
    sql`select user_id as "to" from notices where kind = 'request-glass' and about = ${id}`,
  );
  expect(rows.map((r) => r.to).sort()).toEqual([first!.person.id, second!.person.id].sort());
  const { items } = await boss.call(contract.audit.list, { query: { action: "requests.breakGlass" } });
  expect(items[0]!.details).toMatchObject({ breakGlass: true });
});

test("a rule whose outside service is down, slow, confused or says no never approves", async () => {
  const slug = await project();
  const p = { project: slug };
  let mode = "down";
  const seen: { signature: string | null; body: string }[] = [];
  const service = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.text();
      seen.push({ signature: request.headers.get("hirz-signature"), body });
      const { id } = JSON.parse(body);
      if (mode === "down") return new Response("no", { status: 503 });
      if (mode === "redirect") return Response.redirect("https://example.com/yes");
      if (mode === "html") return new Response("<b>approve: true</b>");
      if (mode === "text") return Response.json({ approve: "true", id });
      if (mode === "other") return Response.json({ approve: true, id: crypto.randomUUID() });
      if (mode === "no") return Response.json({ approve: false, id });
      return Response.json({ approve: true, id });
    },
  });
  const { id: policy } = await boss.call(policies.create, {
    ...p,
    body: {
      kind: "access",
      name: "Outside",
      environments: ["prod"],
      steps: [{ approvers: [user(first!)], needed: 1 }],
      auto: { kind: "webhook", url: service.url.href },
      autoToken: "a shared signing key",
    },
  });
  const worker = await start(server.config, { worker: true, mail: async () => {} });
  await work(worker);
  const outcome = async () => {
    const { id } = await ask(dev!, slug);
    return until(async () => {
      const row = await boss.call(requests.get, { ...p, request: id });
      return row.auto !== "waiting" && row;
    });
  };
  for (const [now, auto] of [
    ["down", "unreachable"],
    ["redirect", "unreachable"],
    ["html", "unreachable"],
    ["text", "no"],
    ["other", "no"],
    ["no", "no"],
  ] as const) {
    mode = now;
    expect([now, await outcome()]).toEqual([now, expect.objectContaining({ status: "open", auto })]);
  }
  mode = "yes";
  const yes = await outcome();
  expect(yes).toMatchObject({ status: "approved", auto: "yes" });
  expect(yes && yes.reviews[0]!.name).toBe("Rule (webhook)");
  const last = seen.at(-1)!;
  expect(last.signature).toBe(
    `sha256=${new Bun.CryptoHasher("sha256", "a shared signing key").update(last.body).digest("hex")}`,
  );
  // A new address does not get the key that was typed for the old one.
  await boss.call(policies.update, {
    ...p,
    policy,
    body: { auto: { kind: "webhook", url: "http://localhost:1/steal" } },
  });
  const { rows } = await server.database.system.execute<{ sealed: Buffer | null }>(
    sql`select sealed from policies where id = ${policy}`,
  );
  expect(rows[0]!.sealed).toBeNull();
  await service.stop(true);
  expect(await outcome()).toMatchObject({ status: "open", auto: "unreachable" });
  await worker.stop();
}, 60_000);

test("a request ends with the person who made it, and a member of nothing sees nothing", async () => {
  const slug = await project();
  const guest = await join(server, boss, "Guest");
  const { id } = await ask(dev!, slug);
  expect((await guest.call(requests.list, {})).items).toEqual([]);
  expect(await code(guest.call(requests.get, { project: slug, request: id }))).toBe("not_found");
  // A viewer who is not an approver does not see what others ask for.
  expect((await first!.call(requests.list, { query: { project: slug } })).items).toEqual([]);
  expect((await boss.call(requests.list, { query: { project: slug } })).items).toHaveLength(1);
  const { items } = await boss.call(organizations.members, { query: { search: "dev" } });
  await boss.call(organizations.removeMember, { member: items[0]!.id });
  expect((await boss.call(requests.get, { project: slug, request: id })).status).toBe("canceled");
});

test("addresses inside a private network are known in every spelling", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "169.254.169.254",
    "::1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "fd00::1",
    "fe80::1",
    "0.0.0.0",
    "100.64.0.1",
  ])
    expect([address, isInside(address)]).toEqual([address, true]);
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "172.32.0.1"])
    expect([address, isInside(address)]).toEqual([address, false]);
});

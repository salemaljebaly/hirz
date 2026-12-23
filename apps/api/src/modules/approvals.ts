import { type AnswerInput, contract } from "@hirz/contracts";
import {
  certificateClients,
  environments,
  grants,
  groupMembers,
  groups,
  members,
  type PolicyStep,
  policies,
  projects,
  type Rule,
  requests,
  reviews,
  rotations,
  secrets,
  secretVersions,
} from "@hirz/db";
import { matches } from "@hirz/permissions";
import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { isUuid, personById, projectContext, standing } from "../core/access";
import { asSystem } from "../core/as-system";
import type { Actor, Context, ProjectContext, Services } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { mayGive } from "../core/give";
import type { JobData } from "../core/jobs";
import type { Api } from "../core/server";
import { askOutside } from "./auto-approval";
import { issueApproved, type StoredCertificate } from "./certificates/issue";
import { type AskedSigning, placeOf as keyPlace, permitSigning, type StoredSigning } from "./keys/signing";
import { adminsOf, inform, peopleIn } from "./notices";
import { beginApproved } from "./rotations/engine";
import type { Listed, StoredChange } from "./secrets/change";
import { environmentOf, folderAt } from "./secrets/places";
import { applyWishes, fileOf, openContent, type Wish } from "./secrets/store";

type Row = typeof requests.$inferSelect;
type Policy = typeof policies.$inferSelect;
type StoredAccess = { rules: Rule[]; hours: number; path: string; actions: string[] };
type AskedCertificate = AnswerInput<typeof contract.requests.get>["certificate"];
type Summary = {
  environment: string;
  changes?: Listed[];
  certificate?: AskedCertificate;
  signing?: AskedSigning;
} & Record<string, unknown>;

const showPolicy = (row: Policy): AnswerInput<typeof contract.policies.create> => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});

/** What the person who looks is to a request: which groups they are in, and what they may do in its project. */
type Viewer = { id: string | null; groupIds: string[]; project: Pick<ProjectContext, "can"> };
async function viewerOf(ctx: Context, project: Pick<ProjectContext, "can">): Promise<Viewer> {
  // Only a person who is there as themselves decides. A token of theirs with limits may leave this out.
  const id =
    ctx.actor.kind === "user" && ctx.actor.principal.kind === "user" && !ctx.actor.assumedBy ? ctx.actor.id : null;
  const mine = id
    ? await ctx.tx
        .select({ id: groupMembers.groupId })
        .from(groupMembers)
        .where(and(eq(groupMembers.principalKind, "user"), eq(groupMembers.principalId, id)))
    : [];
  return { id, groupIds: mine.map((g) => g.id), project };
}
/** Who decides where a step names nobody. */
const keeps = {
  access: "access.manage",
  change: "policies.manage",
  certificate: "certificates.manage",
  signing: "keys.manage",
} as const;
const isApprover = (step: PolicyStep | undefined, kind: Row["kind"], viewer: Viewer) =>
  !!step &&
  !!viewer.id &&
  (step.approvers.length
    ? step.approvers.some((a) => (a.kind === "user" ? a.id === viewer.id : viewer.groupIds.includes(a.id)))
    : viewer.project.can(keeps[kind]));

/** The first step that does not have enough approvals yet. */
const waitingStep = (row: Row, given: { step: number; decision: string }[]) => {
  const at = row.steps.findIndex(
    (step, i) => given.filter((r) => r.step === i && r.decision === "approve").length < step.needed,
  );
  return at < 0 ? row.steps.length : at;
};

async function show(
  ctx: Context,
  row: Row,
  project: { slug: string; name: string },
  viewer: Viewer,
): Promise<AnswerInput<typeof contract.requests.ask>> {
  const given = await ctx.tx.select().from(reviews).where(eq(reviews.requestId, row.id));
  const step = waitingStep(row, given);
  const [policy] = row.policyId ? await ctx.tx.select().from(policies).where(eq(policies.id, row.policyId)) : [];
  const own = row.requesterKind === "user" && row.requesterId === viewer.id;
  const open = row.status === "open" && row.expiresAt > new Date();
  return {
    id: row.id,
    project: { slug: project.slug, name: project.name },
    kind: row.kind,
    status: row.status === "open" && !open ? "expired" : row.status,
    requester: { kind: row.requesterKind, id: row.requesterId, name: row.requesterName },
    reason: row.reason,
    environment: (row.summary as Summary).environment,
    brokeGlass: row.brokeGlass,
    step,
    steps: row.steps.length,
    mayReview:
      open && !own && isApprover(row.steps[step], row.kind, viewer) && !given.some((r) => r.reviewerId === viewer.id),
    mayBreakGlass: open && own && !!policy?.breakGlass,
    policy: policy?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}
const maySee = (row: Row, viewer: Viewer, ctx: Context) =>
  (row.requesterKind === ctx.actor.principal.kind && row.requesterId === ctx.actor.principal.id) ||
  row.steps.some((step) => isApprover(step, row.kind, viewer)) ||
  viewer.project.can("access.read");

async function requestOf(ctx: Context, id: string, lock = false) {
  const query = ctx.tx
    .select()
    .from(requests)
    .where(and(eq(requests.projectId, ctx.project.row.id), sql`${requests.id}::text = ${id}`));
  const [row] = await (lock ? query.for("update") : query);
  const viewer = await viewerOf(ctx, ctx.project);
  if (!row || !maySee(row, viewer, ctx)) throw notFound("The request");
  return { row, viewer };
}
const contentOf = async <T>(ctx: Context, row: Row): Promise<T> =>
  JSON.parse((await ctx.project.keys()).open(row.content, { request: row.id }).toString("utf8"));

/** Everybody who can decide on this step. */
async function approversOf(ctx: Context, row: Row, step: number): Promise<string[]> {
  const wanted = row.steps[step]?.approvers ?? [];
  const idsOf = (kind: string) => wanted.filter((a) => a.kind === kind).map((a) => a.id);
  const people = wanted.length
    ? [...idsOf("user"), ...(await peopleIn(ctx.tx, idsOf("group")))]
    : await adminsOf(ctx.tx, row.projectId);
  return people.filter((id) => id !== row.requesterId);
}
type Told = "request-open" | "request-closed" | "request-glass";
const tell = async (ctx: Context, kind: Told, row: Row, people: string[]) => {
  const { environment, path, certificate, signing } = row.summary as Summary & { path?: string };
  const place = certificate
    ? [...certificate.names, certificate.commonName][0]
    : signing
      ? signing.key
      : `${environment}${path && path !== "/" ? path : ""}`;
  const { name, slug } = ctx.project.row;
  await inform({ tx: ctx.tx, jobs: ctx.services.jobs }, { orgId: ctx.org.id, projectId: row.projectId }, people, {
    kind,
    about: row.id,
    data: {
      who: row.requesterName,
      project: name,
      place: `${name}, ${place}`,
      reason: row.reason,
      ...(certificate && { certificate: "yes" }),
      ...(signing && { signing: signing.key }),
      status: row.status,
      access: row.kind === "access" ? "yes" : "",
    },
    page: `/requests/${slug}/${row.id}`,
  });
};
const reported = (row: Row) => ({
  id: row.id,
  kind: row.kind,
  environment: (row.summary as Summary).environment,
  key: (row.summary as Summary).signing?.key ?? null,
  requester: row.requesterName,
});

/** Called for every new request, whatever made it: tells the approvers, and asks the outside system if there is one. */
export async function opened(ctx: Context, id: string) {
  const [row] = await ctx.tx.select().from(requests).where(eq(requests.id, id));
  const [policy] = row!.policyId ? await ctx.tx.select().from(policies).where(eq(policies.id, row!.policyId)) : [];
  if (policy?.auto) {
    await ctx.tx.update(requests).set({ autoState: "waiting" }).where(eq(requests.id, id));
    await ctx.services.jobs.send(ctx.tx, "requests.ask-outside", { orgId: ctx.org.id, id, projectId: row!.projectId });
  }
  await tell(ctx, "request-open", row!, await approversOf(ctx, row!, 0));
  ctx.emit("request.opened", reported(row!));
}

const close = async (ctx: Context, row: Row, status: Row["status"], more: Partial<Row> = {}) => {
  const [next] = await ctx.tx
    .update(requests)
    .set({ ...more, status, closedAt: new Date() })
    .where(eq(requests.id, row.id))
    .returning();
  if (status !== "merged") await ctx.tx.delete(rotations).where(eq(rotations.requestId, row.id));
  ctx.note({ request: row.id, status });
  ctx.emit("request.closed", { ...reported(next!), status, emergency: next!.brokeGlass });
  if (row.requesterKind === "user") await tell(ctx, "request-closed", next!, [row.requesterId]);
  return next!;
};

/** The one who asked, as they are now. Somebody who left or lost the right meanwhile gets nothing. */
async function requesterOf(ctx: Context, row: Row): Promise<{ actor: Actor; project: ProjectContext } | undefined> {
  const kind = row.requesterKind as "user" | "machine";
  if (row.kind === "certificate" && kind === "machine") {
    // A program that comes over ACME, EST or SCEP has no rights of its own. That it is still there is all it needs.
    const [client] = await ctx.tx.select().from(certificateClients).where(eq(certificateClients.id, row.requesterId));
    const who = { id: row.requesterId, name: client?.name ?? "" };
    const actor: Actor = {
      kind,
      principal: { kind, id: who.id },
      ...who,
      email: null,
      secondFactor: null,
      limits: null,
    };
    if (client) return { actor, project: { ...ctx.project, can: () => true, need: () => {} } };
  }
  const person = kind === "user" ? await personById(ctx.services.system, row.requesterId) : undefined;
  const actor: Actor = {
    kind,
    principal: { kind, id: row.requesterId },
    id: row.requesterId,
    name: row.requesterName,
    email: person?.email ?? null,
    secondFactor: null,
    limits: null,
  };
  const own = await standing(ctx.tx, actor);
  if (!own) return;
  const project = await projectContext({ ...ctx, actor }, own, row.projectId).catch(() => undefined);
  return project && { actor, project };
}

/** Every step is done: give the access, or write the change exactly as it was frozen when it was asked for. */
async function carryOut(ctx: Context, row: Row, more: Partial<Row> = {}): Promise<Row> {
  const requester = await requesterOf(ctx, row);
  if (!requester) return close(ctx, row, "refused", more);
  if (row.kind === "access") {
    const { rules, hours } = await contentOf<StoredAccess>(ctx, row);
    await ctx.tx.insert(grants).values({
      orgId: ctx.org.id,
      projectId: row.projectId,
      principalKind: row.requesterKind as "user",
      principalId: row.requesterId,
      rules,
      reason: row.reason,
      requestId: row.id,
      createdBy: `request ${row.id}`,
      expiresAt: new Date(Date.now() + hours * 3_600_000),
    });
    return close(ctx, row, "approved", more);
  }
  if (row.kind === "certificate") {
    const wish = await contentOf<StoredCertificate>(ctx, row);
    try {
      await ctx.tx.transaction((tx) =>
        issueApproved({ ...ctx, tx, actor: requester.actor, project: ctx.project }, wish, (action, name) =>
          requester.project.need(action, { environment: "", path: "", name, tags: [] }),
        ),
      );
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      ctx.note({ refused: error.message });
      return close(ctx, row, error.code === "not_allowed" ? "refused" : "outdated", more);
    }
    return close(ctx, row, "merged", more);
  }
  if (row.kind === "signing") {
    const stored = await contentOf<StoredSigning>(ctx, row);
    try {
      await permitSigning(ctx, row, stored, (action, name) => requester.project.need(action, keyPlace(name)));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      ctx.note({ refused: error.message });
      return close(ctx, row, error.code === "not_allowed" ? "refused" : "outdated", more);
    }
    return close(ctx, row, "approved", more);
  }
  const change = await contentOf<StoredChange>(ctx, row);
  const [environment] = await ctx.tx.select().from(environments).where(eq(environments.id, change.environmentId));
  const stillMay = change.wishes.every((wish) => {
    const place = { environment: environment?.slug ?? "", path: wish.kind === "put" ? wish.place.path : wish.path };
    return requester.project.can(wish.kind === "delete" ? "secrets.delete" : "secrets.write", {
      ...place,
      name: wish.kind === "put" ? wish.place.name : wish.name,
      tags: wish.kind === "write" ? (wish.tags ?? []) : [],
    });
  });
  const mayRotate = change.rotation
    ? (row.summary as Summary).changes!.every(({ path }) =>
        requester.project.can("rotations.manage", { environment: environment?.slug ?? "", path }),
      )
    : true;
  if (!environment || !stillMay || !mayRotate) return close(ctx, row, "refused", more);
  try {
    // A savepoint: when the target changed meanwhile nothing is written, and the request still closes.
    await ctx.tx.transaction(async (tx) => {
      const own = { ...ctx, tx, actor: requester.actor, project: ctx.project };
      if (change.rotation) await beginApproved(own, environment.id, change.rotation);
      else await applyWishes(own, environment, change.wishes, change.message);
    });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    ctx.note({ outdated: error.code });
    return close(ctx, row, "outdated", more);
  }
  return close(ctx, row, "merged", more);
}

/** Approvers have to exist, and be enough. */
export async function checkSteps(ctx: Pick<Context, "tx">, steps: PolicyStep[]) {
  for (const { approvers, needed } of steps) {
    const users = approvers.filter((a) => a.kind === "user").map((a) => a.id);
    const teams = approvers.filter((a) => a.kind === "group").map((a) => a.id);
    if (teams.some((id) => !isUuid(id))) throw notFound("The group");
    const [people] = users.length
      ? await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(members).where(inArray(members.userId, users))
      : [{ n: 0 }];
    const [found] = teams.length
      ? await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(groups).where(inArray(groups.id, teams))
      : [{ n: 0 }];
    if (people!.n !== new Set(users).size || found!.n !== new Set(teams).size) throw notFound("One of the approvers");
    if (approvers.length && !teams.length && new Set(users).size < needed)
      throw new Refusal("invalid_request", "A step asks for more approvals than it has approvers.");
  }
}

export function approvalsModule(api: Api) {
  const policyOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx
      .select()
      .from(policies)
      .where(and(eq(policies.projectId, ctx.project.row.id), sql`${policies.id}::text = ${id}`))
      .for("update");
    if (!row) throw notFound("The policy");
    return row;
  };
  /** Nobody lets others hand out what they could not hand out themselves. */
  const check = async (
    ctx: Context,
    policy: { kind: string; steps: PolicyStep[]; environments: string[]; path: string },
  ) => {
    await checkSteps(ctx, policy.steps);
    if (policy.kind === "access")
      mayGive(
        { ...ctx, rules: ctx.project.rules },
        [
          {
            effect: "allow",
            actions: [...contract.requests.ask.body!.shape.actions.element.options],
            environments: policy.environments,
            paths: [policy.path],
          },
        ],
        "project",
      );
  };
  const sealed = async (ctx: Context, id: string, token: string | undefined) =>
    token === undefined ? {} : { sealed: (await ctx.project.keys()).seal(token, { policy: id }) };

  api.group("policies", contract.policies, {
    list: async (ctx) => ({
      items: (
        await ctx.tx.select().from(policies).where(eq(policies.projectId, ctx.project.row.id)).orderBy(asc(policies.id))
      ).map(showPolicy),
    }),
    create: async (ctx, { body: { autoToken, ...body } }) => {
      await check(ctx, body);
      const id = Bun.randomUUIDv7();
      const [row] = await ctx.tx
        .insert(policies)
        .values({
          id,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          ...body,
          ...(await sealed(ctx, id, autoToken)),
        })
        .returning();
      ctx.note({
        target: body.name,
        kind: body.kind,
        environments: body.environments,
        path: body.path,
        steps: body.steps,
      });
      return showPolicy(row!);
    },
    update: async (ctx, { params, body: { autoToken, ...body } }) => {
      const old = await policyOf(ctx, params.policy);
      await check(ctx, { ...old, ...body });
      const target = (rule: Policy["auto"] | undefined) =>
        rule && JSON.stringify("site" in rule ? rule.site : "url" in rule ? rule.url : rule.kind);
      // The stored sign-in was typed for the old address. It is not sent to a new one.
      const moved = body.auto !== undefined && target(body.auto) !== target(old.auto);
      const [row] = await ctx.tx
        .update(policies)
        .set({ ...body, ...(moved && { sealed: null }), ...(await sealed(ctx, old.id, autoToken)) })
        .where(eq(policies.id, old.id))
        .returning();
      ctx.note({ target: old.name, ...body });
      return showPolicy(row!);
    },
    delete: async (ctx, { params }) => {
      const old = await policyOf(ctx, params.policy);
      await ctx.tx.delete(policies).where(eq(policies.id, old.id));
      ctx.note({ target: old.name });
      return done;
    },
  });

  api.group("requests", contract.requests, {
    list: async (ctx, { query }) => {
      const items: AnswerInput<typeof contract.requests.ask>[] = [];
      const contexts = new Map<string, { project: ProjectContext; viewer: Viewer } | null>();
      let after = query.after;
      // Rows this person may not see are skipped, so more are read until the page is full.
      while (items.length <= query.limit) {
        const rows = await ctx.tx
          .select({ row: requests, slug: projects.slug })
          .from(requests)
          .innerJoin(projects, and(eq(projects.id, requests.projectId), isNull(projects.deletedAt)))
          .where(
            and(
              query.state === "open" ? eq(requests.status, "open") : sql`${requests.status} <> 'open'`,
              after ? lt(requests.id, after) : undefined,
              query.project
                ? or(eq(projects.slug, query.project), sql`${projects.id}::text = ${query.project}`)
                : undefined,
            ),
          )
          .orderBy(desc(requests.id))
          .limit(100);
        for (const { row } of rows) {
          after = row.id;
          let at = contexts.get(row.projectId);
          if (at === undefined) {
            const project = await ctx.openProject(row.projectId).catch(() => null);
            at = project && { project, viewer: await viewerOf(ctx, project) };
            contexts.set(row.projectId, at);
          }
          if (at && maySee(row, at.viewer, ctx)) items.push(await show(ctx, row, at.project.row, at.viewer));
          if (items.length > query.limit) break;
        }
        if (rows.length < 100) break;
      }
      const page = items.slice(0, query.limit);
      return { items: page, next: items.length > query.limit ? page.at(-1)!.id : null };
    },
    get: async (ctx, { params, query }) => {
      const { row, viewer } = await requestOf(ctx, params.request);
      const base = await show(ctx, row, ctx.project.row, viewer);
      const given = await ctx.tx
        .select()
        .from(reviews)
        .where(eq(reviews.requestId, row.id))
        .orderBy(asc(reviews.createdAt));
      const names = async (step: PolicyStep) => {
        const found: { kind: string; name: string }[] = [];
        for (const { kind, id } of step.approvers) {
          const [team] = kind === "group" ? await ctx.tx.select().from(groups).where(eq(groups.id, id)) : [];
          const person = kind === "user" ? await personById(ctx.tx, id) : undefined;
          found.push({ kind, name: team?.name ?? person?.name ?? "—" });
        }
        return found;
      };
      const approvals = [];
      for (const [step, wanted] of row.steps.entries())
        approvals.push({ step, needed: wanted.needed, approvers: await names(wanted) });
      ctx.note({ target: row.id, revealed: query.reveal });
      return {
        ...base,
        ticket: row.ticket,
        auto: row.autoState,
        access: row.kind === "access" ? await contentOf<StoredAccess>(ctx, row) : null,
        certificate: (row.summary as Summary).certificate ?? null,
        signing: (row.summary as Summary).signing ?? null,
        changes: row.kind === "change" ? await changesOf(ctx, row, query.reveal) : [],
        approvals,
        reviews: given.map((r) => ({
          step: r.step,
          name: r.reviewerName,
          decision: r.decision,
          comment: r.comment,
          at: r.createdAt.toISOString(),
        })),
      };
    },
    ask: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      const rows = await ctx.tx
        .select()
        .from(policies)
        .where(and(eq(policies.projectId, ctx.project.row.id), eq(policies.kind, "access")))
        .orderBy(asc(policies.id));
      // The most demanding policy that touches the place counts, also when only a part of it is asked for or it is a part of it.
      const inside = body.path === "/" ? "/**" : `${body.path}/**`;
      const policy = rows
        .filter(
          (p) =>
            p.environments.some((e) => matches(e, environment.slug)) &&
            (matches(p.path, body.path) || matches(inside, p.path.replace(/\/\*\*$/, "") || "/")),
        )
        .sort((a, b) => weight(b.steps) - weight(a.steps))[0];
      if (policy?.maxHours && body.hours > policy.maxHours)
        throw new Refusal("invalid_request", `This policy allows ${policy.maxHours} hours at most.`, {
          maxHours: policy.maxHours,
        });
      const rules: Rule[] = [
        {
          effect: "allow",
          actions: [...new Set(["secrets.list", ...body.actions])],
          environments: [environment.slug],
          paths: [inside],
        },
      ];
      const id = Bun.randomUUIDv7();
      const content: StoredAccess = { rules, hours: body.hours, path: body.path, actions: body.actions };
      const [row] = await ctx.tx
        .insert(requests)
        .values({
          id,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          policyId: policy?.id ?? null,
          kind: "access",
          steps: policy?.steps ?? [{ approvers: [], needed: 1 }],
          requesterKind: ctx.actor.principal.kind,
          requesterId: ctx.actor.principal.id,
          requesterName: ctx.actor.name,
          reason: body.reason,
          ticket: body.ticket ?? null,
          content: (await ctx.project.keys()).seal(JSON.stringify(content), { request: id }),
          summary: { environment: environment.slug, path: body.path, actions: body.actions, hours: body.hours },
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        })
        .returning();
      await opened(ctx, id);
      ctx.note({
        target: id,
        environment: environment.slug,
        path: body.path,
        actions: body.actions,
        hours: body.hours,
      });
      return show(ctx, row!, ctx.project.row, await viewerOf(ctx, ctx.project));
    },
    review: async (ctx, { params, body }) => {
      // The row is held, so two approvals at the same instant are counted one after the other.
      const { row, viewer } = await requestOf(ctx, params.request, true);
      const given = await ctx.tx.select().from(reviews).where(eq(reviews.requestId, row.id));
      const step = waitingStep(row, given);
      ctx.note({ target: row.id, decision: body.decision, step });
      if (row.status !== "open" || row.expiresAt <= new Date())
        throw new Refusal("conflict", "This request is not open any more.", { status: row.status });
      if (row.requesterKind === "user" && row.requesterId === ctx.actor.principal.id)
        throw new Refusal("not_allowed", "Nobody decides on their own request.");
      if (!viewer.id || !isApprover(row.steps[step], row.kind, viewer))
        throw new Refusal("not_allowed", "It is not your turn to decide on this request.", { step });
      if (given.some((r) => r.reviewerId === viewer.id))
        throw new Refusal("not_allowed", "You have already decided. Another person has to do this step.");
      // Where a policy names people, whoever wrote it answered for this. Otherwise whoever says yes gives it.
      if (body.decision === "approve" && row.kind === "access" && !row.steps[step]!.approvers.length)
        mayGive({ ...ctx, rules: ctx.project.rules }, (await contentOf<StoredAccess>(ctx, row)).rules, "project");
      await ctx.tx.insert(reviews).values({
        orgId: ctx.org.id,
        requestId: row.id,
        step,
        reviewerId: viewer.id,
        reviewerName: ctx.actor.name,
        decision: body.decision,
        comment: body.comment,
      });
      const next = waitingStep(row, [...given, { step, decision: body.decision }]);
      let result = row;
      if (body.decision === "refuse") result = await close(ctx, row, "refused");
      else if (next === row.steps.length) result = await carryOut(ctx, row);
      else if (next !== step) await tell(ctx, "request-open", row, await approversOf(ctx, row, next));
      return show(ctx, result, ctx.project.row, viewer);
    },
    breakGlass: async (ctx, { params, body }) => {
      const { row, viewer } = await requestOf(ctx, params.request, true);
      const now = await show(ctx, row, ctx.project.row, viewer);
      ctx.note({ target: row.id, breakGlass: true, reason: body.reason });
      if (!now.mayBreakGlass) throw new Refusal("not_allowed", "The policy of this place has no way around it.");
      const everybody: string[] = [];
      for (const step of row.steps.keys()) everybody.push(...(await approversOf(ctx, row, step)));
      const reason = `${row.reason}\nEmergency: ${body.reason}`;
      const result = await carryOut(ctx, row, { brokeGlass: true, reason });
      await tell(ctx, "request-glass", result, [...new Set(everybody)]);
      return show(ctx, result, ctx.project.row, viewer);
    },
    cancel: async (ctx, { params }) => {
      const { row, viewer } = await requestOf(ctx, params.request, true);
      const own = row.requesterKind === ctx.actor.principal.kind && row.requesterId === ctx.actor.principal.id;
      if (!own) throw new Refusal("not_allowed", "Only the one who asked can take a request back.");
      if (row.status !== "open")
        throw new Refusal("conflict", "This request is not open any more.", { status: row.status });
      return show(ctx, await close(ctx, row, "canceled"), ctx.project.row, viewer);
    },
  });
}
const weight = (steps: PolicyStep[]) => steps.reduce((sum, step) => sum + step.needed, 0);

/** Each value before and after. Whoever may not read a value there sees that it changes, and not what it is. */
async function changesOf(ctx: Context, row: Row, reveal: boolean) {
  const { environmentId, wishes, rotation } = await contentOf<StoredChange>(ctx, row);
  const [environment] = await ctx.tx.select().from(environments).where(eq(environments.id, environmentId));
  if (!environment) return [];
  const keys = await ctx.project.keys();
  const open = row.status === "open";
  /** While it waits, what is there now. Afterwards what was there when somebody asked, which may be nothing. */
  const oldAt = async (wish: Exclude<Wish, { kind: "put" }>) => {
    const folder = await folderAt(ctx.tx, environment.id, wish.path);
    if (!folder) return;
    const name = (!open && wish.kind === "write" && wish.newName) || wish.name;
    const asked = wish.kind === "write" ? (wish.expected ?? 0) : 0;
    const [found] = await ctx.tx
      .select({ secret: secrets, version: secretVersions.version, sealed: secretVersions.sealed })
      .from(secrets)
      .leftJoin(
        secretVersions,
        and(
          eq(secretVersions.secretId, secrets.id),
          // A secret with the same name that was made later has versions too.
          open
            ? eq(secretVersions.version, secrets.version)
            : and(eq(secretVersions.version, asked), lte(secretVersions.createdAt, row.createdAt)),
        ),
      )
      .where(
        and(
          eq(secrets.folderId, folder.id),
          eq(secrets.name, name),
          isNull(secrets.ownerId),
          isNull(secrets.deletedAt),
        ),
      );
    return found;
  };
  const items: AnswerInput<typeof contract.requests.get>["changes"] = [];
  if (rotation)
    // The values do not exist yet. The rotation makes them.
    return (row.summary as Summary).changes!.map((one) => ({
      ...one,
      newName: null,
      before: null,
      after: null,
      files: { before: null, after: null },
      changedMeanwhile: false,
    }));
  for (const wish of wishes as Exclude<Wish, { kind: "put" }>[]) {
    if (!("name" in wish)) continue;
    const old = await oldAt(wish);
    // As it is now and as it would be: the wish must not open what is closed.
    const places = [
      { name: wish.name, tags: old?.secret.tags ?? [] },
      ...(wish.kind === "write" ? [{ name: wish.newName ?? wish.name, tags: wish.tags ?? [] }] : []),
    ];
    // That it is a file, and which, is no value: whoever may read it sees that much without asking for it.
    const readable = places.every((one) =>
      ctx.project.can("secrets.read", { environment: environment.slug, path: wish.path, ...one }),
    );
    const before = readable && old?.sealed ? openContent(keys, old.secret, old.version!, old.sealed) : null;
    const after = readable && wish.kind === "write" && wish.value !== undefined ? { ...wish, value: wish.value } : null;
    items.push({
      path: wish.path,
      name: wish.name,
      newName: (wish.kind === "write" && wish.newName) || null,
      kind: wish.kind === "delete" ? "delete" : wish.expected === 0 ? "create" : "update",
      before: reveal ? (before?.value ?? null) : null,
      after: reveal ? (after?.value ?? null) : null,
      files: { before: before && fileOf(before), after: after && fileOf(after) },
      changedMeanwhile: open && wish.kind === "write" && (old?.secret.version ?? 0) !== wish.expected,
    });
  }
  return items;
}

/** The outside system is asked by the worker. A yes counts for every step; anything else leaves the request with the people. */
export async function askOutsideFor(services: Services, { orgId, projectId, id }: JobData["requests.ask-outside"]) {
  const who = { id: "rule", name: "Approval rule", action: "requests.askOutside" };
  const found = await asSystem(services, { orgId, projectId }, who, async (ctx) => {
    const [row] = await ctx.tx.select().from(requests).where(eq(requests.id, id));
    const [policy] = row?.policyId ? await ctx.tx.select().from(policies).where(eq(policies.id, row.policyId)) : [];
    ctx.note({ target: id });
    if (row?.status !== "open" || !policy?.auto || !policy.sealed) return;
    const token = (await ctx.project.keys()).open(policy.sealed, { policy: policy.id }).toString("utf8");
    const person = row.requesterKind === "user" ? await personById(services.system, row.requesterId) : undefined;
    return {
      rule: policy.auto,
      token,
      question: {
        id: row.id,
        kind: row.kind,
        project: ctx.project.row.slug,
        environment: (row.summary as Summary).environment,
        requester: { name: row.requesterName, email: person?.email ?? null },
        reason: row.reason,
        ticket: row.ticket,
      },
    };
  });
  let state: Row["autoState"] = "unreachable";
  if (found) {
    try {
      state = (await askOutside(found.rule, found.token, found.question, services.send)) ? "yes" : "no";
    } catch (error) {
      services.log.warn("An approval rule had no answer", { request: id, error });
    }
  }
  await asSystem(services, { orgId, projectId }, who, async (ctx) => {
    ctx.note({ target: id, answer: state });
    const [row] = await ctx.tx.select().from(requests).where(eq(requests.id, id)).for("update");
    if (row?.status !== "open" || row.expiresAt <= new Date()) return;
    if (state !== "yes")
      return void (await ctx.tx.update(requests).set({ autoState: state }).where(eq(requests.id, id)));
    await ctx.tx.insert(reviews).values({
      orgId,
      requestId: id,
      step: 0,
      reviewerId: "rule",
      reviewerName: `Rule (${found!.rule.kind})`,
      decision: "approve",
    });
    await carryOut(ctx, row, { autoState: "yes" });
  });
}

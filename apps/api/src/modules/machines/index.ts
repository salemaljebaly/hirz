import {
  type Answer,
  type AnswerInput,
  type Body,
  contract,
  type MachineKind,
  machineKinds,
  machineSettings,
} from "@hirz/contracts";
import { hashToken, newToken, sha256 } from "@hirz/crypto";
import {
  clientSecrets,
  grants,
  inOrganization,
  machineMethods,
  machines,
  machineTemplates,
  projects,
  type Transaction,
  tokens,
  usedProofs,
} from "@hirz/db";
import { and, asc, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { record } from "../../core/audit";
import type { Actor, Context, Services } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { mayGive, mayHandOver, organizationRole } from "../../core/give";
import { readSettingsOf, secretFields, split } from "../../core/hidden";
import { limit } from "../../core/limits";
import { inNetworks } from "../../core/network";
import { WrongProof, wrong } from "../../core/proofs";
import { type Api, type OpenContext, open } from "../../core/server";
import { hintOf } from "../tokens";
import { type Proven, prove } from "./proofs";

type Machine = typeof machines.$inferSelect;
type Method = typeof machineMethods.$inferSelect;
type Template = typeof machineTemplates.$inferSelect;
type Settings = Record<string, unknown>;
const iso = (at: Date | null) => at?.toISOString() ?? null;
const inDays = (days: number | null) => (days === null ? null : new Date(Date.now() + days * 86_400_000));

const row = {
  machine: machines,
  methods: sql<
    MachineKind[]
  >`array(select kind from machine_methods m where m.machine_id = ${machines.id} order by kind)`,
  lastUsedAt: sql<string | null>`(select max(last_used_at) from tokens t where t.principal_id = ${machines.id}::text)`,
};
type Row = { machine: Machine; methods: MachineKind[]; lastUsedAt: string | null };
const show = ({ machine, methods, lastUsedAt }: Row): AnswerInput<typeof contract.machines.create> => ({
  id: machine.id,
  name: machine.name,
  role: machine.role,
  attributes: machine.attributes,
  disabled: !!machine.disabledAt,
  methods,
  lastUsedAt: lastUsedAt && new Date(lastUsedAt).toISOString(),
  createdAt: machine.createdAt.toISOString(),
});
const showMethod = (method: Method, template: Template | null): Answer<typeof contract.machines.setMethod> => ({
  id: method.id,
  kind: method.kind,
  template: template && { id: template.id, name: template.name },
  settings: method.settings,
  hasSecret: !!(method.sealed ?? template?.sealed),
  networks: method.networks,
  tokenSeconds: method.tokenSeconds,
  tokenMaxUses: method.tokenMaxUses,
  createdAt: method.createdAt.toISOString(),
});
const showSecret = (
  secret: typeof clientSecrets.$inferSelect,
): AnswerInput<typeof contract.machines.get>["clientSecrets"][number] => ({
  id: secret.id,
  label: secret.label,
  hint: secret.hint,
  uses: secret.uses,
  maxUses: secret.maxUses,
  expiresAt: iso(secret.expiresAt),
  createdAt: secret.createdAt.toISOString(),
});
const showToken = (token: typeof tokens.$inferSelect) => ({
  id: token.id,
  name: token.name,
  kind: token.kind,
  hint: token.hint,
  createdAt: token.createdAt.toISOString(),
  expiresAt: iso(token.expiresAt),
  lastUsedAt: iso(token.lastUsedAt),
});

const sealPlace = (id: string) => ({ use: "machine-settings", id });
async function machineOf(ctx: Pick<Context, "tx">, id: string): Promise<Row> {
  const [found] = await ctx.tx.select(row).from(machines).where(sql`${machines.id}::text = ${id}`).for("update");
  if (!found) throw notFound("The machine identity");
  return found;
}
/** Whoever can sign in as a machine has its rights, so nobody hands out more than they have. */
const handOver = (ctx: Context, { id, role, attributes }: Machine) =>
  mayHandOver(ctx, { kind: "machine", id, role, attributes });
const kindOf = (text: string): MachineKind => {
  if (!machineKinds.includes(text as MachineKind)) throw notFound("This way to sign in");
  return text as MachineKind;
};
const live = (table: typeof tokens | typeof clientSecrets) =>
  and(isNull(table.revokedAt), or(isNull(table.expiresAt), gt(table.expiresAt, sql`now()`)));

type Sealed = { id: string; sealed: Buffer | null } | null | undefined;
async function hiddenOf(services: Services, tx: Transaction, orgId: string, from: Sealed): Promise<Settings> {
  if (!from?.sealed) return {};
  return JSON.parse((await services.keys.openFor(tx, orgId, from.sealed, sealPlace(from.id))).toString("utf8"));
}
/** What counts: the shared settings, with the identity's own on top. */
async function settingsOf(services: Services, tx: Transaction, method: Method, template: Template | null) {
  const { orgId, kind } = method;
  const all = {
    ...template?.settings,
    ...(await hiddenOf(services, tx, orgId, template)),
    ...method.settings,
    ...(await hiddenOf(services, tx, orgId, method)),
  };
  return machineSettings[kind].parse(all) as Settings;
}
const targets = ["url", "host", "issuer"];
/** A stored password was typed for one address. It is asked for again when the address changes. */
function keepHidden(kind: MachineKind, before: Settings, hidden: Settings, next: Settings): Settings {
  if (!targets.some((name) => name in next && name in before && next[name] !== before[name]))
    return { ...hidden, ...next };
  const missing = secretFields(machineSettings[kind]).filter((name) => name in hidden && !(name in next));
  if (missing.length)
    throw new Refusal("invalid_request", "The address changed, so type the password again.", { fields: missing });
  return next;
}

export function machinesModule(api: Api) {
  const { services } = api;
  const templateOf = async (tx: Transaction, id: string | null) => {
    if (!id) return null;
    const [found] = await tx.select().from(machineTemplates).where(sql`${machineTemplates.id}::text = ${id}`);
    if (!found) throw notFound("The shared settings");
    return found;
  };
  const seal = async (ctx: Context, id: string, hidden: Settings) =>
    Object.keys(hidden).length
      ? await services.keys.sealFor(ctx.tx, ctx.org.id, JSON.stringify(hidden), sealPlace(id))
      : null;

  api.group("machines", contract.machines, {
    list: async (ctx, { query }) => {
      const like = query.search && `%${query.search.replace(/[%_\\]/g, "\\$&")}%`;
      const rows = await ctx.tx
        .select(row)
        .from(machines)
        .where(
          and(
            query.after ? gt(machines.id, query.after) : undefined,
            like ? sql`${machines.name} ilike ${like}` : undefined,
          ),
        )
        .orderBy(asc(machines.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit).map(show);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    get: async (ctx, { params }) => {
      const found = await machineOf(ctx, params.machine);
      const { id } = found.machine;
      const methods = await ctx.tx
        .select()
        .from(machineMethods)
        .leftJoin(machineTemplates, eq(machineTemplates.id, machineMethods.templateId))
        .where(eq(machineMethods.machineId, id))
        .orderBy(asc(machineMethods.kind));
      const secrets = await ctx.tx
        .select({ secret: clientSecrets })
        .from(clientSecrets)
        .innerJoin(machineMethods, eq(machineMethods.id, clientSecrets.methodId))
        .where(and(eq(machineMethods.machineId, id), live(clientSecrets)))
        .orderBy(desc(clientSecrets.id));
      const held = await ctx.tx
        .select()
        .from(tokens)
        .where(and(eq(tokens.principalKind, "machine"), eq(tokens.principalId, id), live(tokens)))
        .orderBy(desc(tokens.id))
        .limit(100);
      const places = await ctx.tx
        .select({ slug: projects.slug, name: projects.name, role: grants.role })
        .from(grants)
        .innerJoin(projects, and(eq(projects.id, grants.projectId), isNull(projects.deletedAt)))
        .where(and(eq(grants.principalKind, "machine"), eq(grants.principalId, id)))
        .orderBy(asc(projects.name));
      return {
        ...show(found),
        signIn: methods.map((m) => showMethod(m.machine_methods, m.machine_templates)),
        clientSecrets: secrets.map(({ secret }) => showSecret(secret)),
        tokens: held.map((t) => ({ ...showToken(t), uses: t.uses, maxUses: t.maxUses })),
        projects: places,
      };
    },
    create: async (ctx, { body }) => {
      mayGive(ctx, (await organizationRole(ctx.tx, body.role)).rules, "organization");
      const [machine] = await ctx.tx
        .insert(machines)
        .values({ orgId: ctx.org.id, ...body })
        .returning();
      ctx.note({ target: body.name, role: body.role });
      return show({ machine: machine!, methods: [], lastUsedAt: null });
    },
    update: async (ctx, { params, body: { disabled, ...body } }) => {
      const found = await machineOf(ctx, params.machine);
      const next = { ...found.machine, ...body };
      // Attributes can open doors through patterns in rules, so they count as handing rights over.
      if (body.role !== undefined || body.attributes || disabled === false) {
        await handOver(ctx, found.machine);
        await handOver(ctx, next);
      }
      const [machine] = await ctx.tx
        .update(machines)
        .set({ ...body, ...(disabled !== undefined && { disabledAt: disabled ? new Date() : null }) })
        .where(eq(machines.id, next.id))
        .returning();
      ctx.note({ target: next.name, ...body, disabled });
      return show({ ...found, machine: machine! });
    },
    delete: async (ctx, { params }) => {
      const { machine } = await machineOf(ctx, params.machine);
      await cutOff(ctx, machine);
      for (const table of ["grants", "group_members"])
        await ctx.tx.execute(
          sql`delete from ${sql.identifier(table)} where principal_kind = 'machine' and principal_id = ${machine.id}`,
        );
      await ctx.tx.delete(machines).where(eq(machines.id, machine.id));
      ctx.note({ target: machine.name });
      return done;
    },
    cutOff: async (ctx, { params }) => {
      const { machine } = await machineOf(ctx, params.machine);
      const count = await cutOff(ctx, machine);
      ctx.note({ target: machine.name, ...count });
      return count;
    },
    setMethod: async (ctx, { params, body: { template: templateId, settings, ...limits } }) => {
      const { machine } = await machineOf(ctx, params.machine);
      await handOver(ctx, machine);
      const kind = kindOf(params.kind);
      const [old] = await ctx.tx
        .select()
        .from(machineMethods)
        .where(and(eq(machineMethods.machineId, machine.id), eq(machineMethods.kind, kind)));
      const template = await templateOf(ctx.tx, templateId);
      if (template && template.kind !== kind)
        throw new Refusal("invalid_request", "These settings are for another way.");
      const shared = { ...template?.settings, ...(await hiddenOf(services, ctx.tx, ctx.org.id, template)) };
      const own = keepHidden(kind, old?.settings ?? {}, await hiddenOf(services, ctx.tx, ctx.org.id, old), settings);
      const { shown, hidden } = split(machineSettings[kind], own);
      readSettingsOf(machineSettings[kind], { ...shared, ...shown, ...hidden });
      const id = old?.id ?? Bun.randomUUIDv7();
      const values = { templateId, settings: shown, sealed: await seal(ctx, id, hidden), ...limits };
      const [method] = await ctx.tx
        .insert(machineMethods)
        .values({ id, orgId: ctx.org.id, machineId: machine.id, kind, ...values })
        .onConflictDoUpdate({ target: [machineMethods.machineId, machineMethods.kind], set: values })
        .returning();
      ctx.note({ target: machine.name, method: kind, settings: shown, template: template?.name, ...limits });
      return showMethod(method!, template);
    },
    deleteMethod: async (ctx, { params }) => {
      const { machine } = await machineOf(ctx, params.machine);
      const gone = await ctx.tx
        .delete(machineMethods)
        .where(and(eq(machineMethods.machineId, machine.id), eq(machineMethods.kind, kindOf(params.kind))));
      if (!gone.rowCount) throw notFound("This way to sign in");
      ctx.note({ target: machine.name, method: params.kind });
      return done;
    },
    createClientSecret: async (ctx, { params, body }) => {
      const { machine } = await machineOf(ctx, params.machine);
      await handOver(ctx, machine);
      const [method] = await ctx.tx
        .select()
        .from(machineMethods)
        .where(and(eq(machineMethods.machineId, machine.id), eq(machineMethods.kind, "universal")));
      if (!method) throw new Refusal("invalid_request", "Turn on signing in with a client secret first.");
      const clientSecret = newToken("hzs");
      const [made] = await ctx.tx
        .insert(clientSecrets)
        .values({
          orgId: ctx.org.id,
          methodId: method.id,
          label: body.label,
          hash: hashToken(clientSecret),
          hint: hintOf(clientSecret),
          maxUses: body.maxUses,
          expiresAt: inDays(body.days),
        })
        .returning();
      ctx.note({ target: machine.name, label: body.label, days: body.days, maxUses: body.maxUses });
      return { ...showSecret(made!), clientId: method.id, clientSecret };
    },
    revokeClientSecret: async (ctx, { params }) => {
      const { machine } = await machineOf(ctx, params.machine);
      const [gone] = await ctx.tx
        .update(clientSecrets)
        .set({ revokedAt: new Date() })
        .where(
          and(
            sql`${clientSecrets.id}::text = ${params.secret}`,
            isNull(clientSecrets.revokedAt),
            sql`${clientSecrets.methodId} in (select id from machine_methods where machine_id = ${machine.id})`,
          ),
        )
        .returning();
      if (!gone) throw notFound("The client secret");
      ctx.note({ target: machine.name, label: gone.label });
      return done;
    },
    createToken: async (ctx, { params, body }) => {
      const { machine } = await machineOf(ctx, params.machine);
      await handOver(ctx, machine);
      const [method] = await ctx.tx
        .select()
        .from(machineMethods)
        .where(and(eq(machineMethods.machineId, machine.id), eq(machineMethods.kind, "token")));
      if (!method) throw new Refusal("invalid_request", "Turn on signing in with a token first.");
      const token = newToken("hzm");
      const [made] = await ctx.tx
        .insert(tokens)
        .values({ ...tokenFor(machine, method, token), name: body.name, expiresAt: inDays(body.days) })
        .returning();
      ctx.note({ target: machine.name, token: body.name, days: body.days });
      return { ...showToken(made!), limits: null, token };
    },
    revokeToken: async (ctx, { params }) => {
      const { machine } = await machineOf(ctx, params.machine);
      const [gone] = await ctx.tx
        .update(tokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            sql`${tokens.id}::text = ${params.token}`,
            eq(tokens.principalKind, "machine"),
            eq(tokens.principalId, machine.id),
            isNull(tokens.revokedAt),
          ),
        )
        .returning();
      if (!gone) throw notFound("The token");
      ctx.note({ target: machine.name, token: gone.name });
      return done;
    },
    signIn: open((ctx, { body }) => signIn(ctx, body)),
  });

  api.group("machineTemplates", contract.machineTemplates, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select({ template: machineTemplates, used })
        .from(machineTemplates)
        .orderBy(asc(machineTemplates.name));
      return { items: rows.map((r) => showTemplate(r.template, r.used)) };
    },
    create: async (ctx, { body }) => {
      const id = Bun.randomUUIDv7();
      const { shown, hidden } = split(machineSettings[body.kind], body.settings);
      const [made] = await ctx.tx
        .insert(machineTemplates)
        .values({
          id,
          orgId: ctx.org.id,
          name: body.name,
          kind: body.kind,
          settings: shown,
          sealed: await seal(ctx, id, hidden),
        })
        .returning();
      ctx.note({ target: body.name, method: body.kind, settings: shown });
      return showTemplate(made!, 0);
    },
    update: async (ctx, { params, body }) => {
      const old = (await templateOf(ctx.tx, params.template))!;
      const users = await ctx.tx
        .select({ method: machineMethods, machine: machines })
        .from(machineMethods)
        .innerJoin(machines, eq(machines.id, machineMethods.machineId))
        .where(eq(machineMethods.templateId, old.id));
      let sealed = old.sealed;
      let shown = old.settings;
      if (body.settings) {
        // Whoever decides how these machines sign in could sign in as each of them.
        for (const { machine } of users) await handOver(ctx, machine);
        const next = keepHidden(
          old.kind,
          old.settings,
          await hiddenOf(services, ctx.tx, ctx.org.id, old),
          body.settings,
        );
        const parts = split(machineSettings[old.kind], next);
        shown = parts.shown;
        for (const { method } of users)
          readSettingsOf(machineSettings[old.kind], {
            ...next,
            ...method.settings,
            ...(await hiddenOf(services, ctx.tx, ctx.org.id, method)),
          });
        sealed = await seal(ctx, old.id, parts.hidden);
      }
      const [made] = await ctx.tx
        .update(machineTemplates)
        .set({ ...(body.name && { name: body.name }), settings: shown, sealed })
        .where(eq(machineTemplates.id, old.id))
        .returning();
      ctx.note({ target: old.name, settings: shown, machines: users.length });
      return showTemplate(made!, users.length);
    },
    delete: async (ctx, { params }) => {
      const old = (await templateOf(ctx.tx, params.template))!;
      await ctx.tx.delete(machineTemplates).where(eq(machineTemplates.id, old.id));
      ctx.note({ target: old.name });
      return done;
    },
  });

  /** Somebody at the door. Every refusal looks the same from outside; the reason is in the audit log. */
  async function signIn(ctx: OpenContext, proof: Body<typeof contract.machines.signIn>) {
    const { ip, client, id: requestId } = ctx.request;
    const target = proof.method === "universal" ? proof.clientId : proof.machine;
    await limit(services.system, `machine/${ip}`, 600, 60);
    const refuse = () => new Refusal("not_signed_in", "This proof was not taken. The audit log says why.");
    const [found] = await services.system
      .select({ method: machineMethods, machine: machines, template: machineTemplates })
      .from(machineMethods)
      .innerJoin(machines, eq(machines.id, machineMethods.machineId))
      .leftJoin(machineTemplates, eq(machineTemplates.id, machineMethods.templateId))
      .where(
        and(
          eq(machineMethods.kind, proof.method),
          proof.method === "universal" ? eq(machineMethods.id, target) : eq(machineMethods.machineId, target),
        ),
      );
    if (!found) throw refuse();
    const { method, machine, template } = found;
    const { orgId } = machine;
    const actor: Actor = {
      kind: "machine",
      principal: { kind: "machine", id: machine.id },
      id: machine.id,
      name: machine.name,
      email: null,
      secondFactor: null,
      limits: null,
    };
    const write = (tx: Transaction, outcome: "allowed" | "refused", details: Record<string, unknown>) =>
      record(tx, {
        orgId,
        actor,
        action: "machines.signIn",
        outcome,
        target: machine.name,
        projectId: undefined,
        ip,
        client,
        requestId,
        details: { method: method.kind, ...details },
      });
    try {
      if (machine.disabledAt) wrong("This identity is cut off.");
      if (method.networks.length && !inNetworks(ip, method.networks)) wrong("Not from this network.");
      let proven: Proven | undefined;
      if (proof.method !== "universal") {
        const settings = await inOrganization(services.app, orgId, (tx) => settingsOf(services, tx, method, template));
        proven = await prove(services, proof.method, settings, proof);
      }
      return await inOrganization(services.app, orgId, async (tx) => {
        const who = proof.method === "universal" ? await useSecret(tx, method, proof.clientSecret) : proven!.who;
        if (proven?.once) await useOnce(tx, orgId, ip, proven.once);
        const token = newToken("hzm");
        const expiresAt = new Date(Date.now() + method.tokenSeconds * 1000);
        await tx
          .insert(tokens)
          .values({ ...tokenFor(machine, method, token), name: who.slice(0, 200) || method.kind, expiresAt });
        await write(tx, "allowed", { who });
        return { token, expiresAt: expiresAt.toISOString(), machine: { id: machine.id, name: machine.name } };
      });
    } catch (error) {
      if (!(error instanceof WrongProof)) throw error;
      await inOrganization(services.app, orgId, (tx) => write(tx, "refused", { reason: error.message }));
      throw refuse();
    }
  }
}

const used = sql<number>`(select count(*)::int from machine_methods m where m.template_id = ${machineTemplates.id})`;
const showTemplate = (row: Template, count: number): Answer<typeof contract.machineTemplates.create> => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  settings: row.settings,
  hasSecret: !!row.sealed,
  machines: count,
  createdAt: row.createdAt.toISOString(),
});
const tokenFor = (machine: Machine, method: Method, token: string) => ({
  orgId: machine.orgId,
  kind: "machine" as const,
  principalKind: "machine" as const,
  principalId: machine.id,
  methodId: method.id,
  hash: hashToken(token),
  hint: hintOf(token),
  maxUses: method.tokenMaxUses,
});

async function cutOff(ctx: Context, machine: Machine) {
  const now = new Date();
  await ctx.tx.update(machines).set({ disabledAt: now }).where(eq(machines.id, machine.id));
  const ended = await ctx.tx
    .update(tokens)
    .set({ revokedAt: now })
    .where(and(eq(tokens.principalKind, "machine"), eq(tokens.principalId, machine.id), isNull(tokens.revokedAt)));
  const secrets = await ctx.tx
    .update(clientSecrets)
    .set({ revokedAt: now })
    .where(
      and(
        isNull(clientSecrets.revokedAt),
        sql`${clientSecrets.methodId} in (select id from machine_methods where machine_id = ${machine.id})`,
      ),
    );
  return { tokens: ended.rowCount ?? 0, clientSecrets: secrets.rowCount ?? 0 };
}

/** Counted in the statement that finds it, so two sign-ins cannot share the last use. */
async function useSecret(tx: Transaction, method: Method, secret: string) {
  const [taken] = await tx
    .update(clientSecrets)
    .set({ uses: sql`${clientSecrets.uses} + 1` })
    .where(
      and(
        eq(clientSecrets.hash, hashToken(secret)),
        eq(clientSecrets.methodId, method.id),
        live(clientSecrets),
        or(isNull(clientSecrets.maxUses), sql`${clientSecrets.uses} < ${clientSecrets.maxUses}`),
      ),
    )
    .returning();
  return taken ? `Client secret ${taken.label || taken.hint}` : wrong("This client secret is wrong, used up or ended.");
}
async function useOnce(tx: Transaction, orgId: string, address: string, once: NonNullable<Proven["once"]>) {
  const hash = sha256(once.proof);
  const written = await tx
    .insert(usedProofs)
    .values({ orgId, hash, address, expiresAt: once.until })
    .onConflictDoNothing();
  if (written.rowCount) return;
  const [first] = await tx.select().from(usedProofs).where(eq(usedProofs.hash, hash));
  if (once.reuse === "never" || first?.address !== address) wrong("This proof was already used.");
}

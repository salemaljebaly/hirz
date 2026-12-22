import { randomInt } from "node:crypto";
import { contract } from "@hirz/contracts";
import { hashToken, newToken, sha256 } from "@hirz/crypto";
import { deviceLogins, inOrganization, tokens } from "@hirz/db";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { personById, standing } from "../core/access";
import { record } from "../core/audit";
import { done, notFound, Refusal } from "../core/errors";
import { limit } from "../core/limits";
import { type Api, open } from "../core/server";
import { hintOf } from "./tokens";

/** No vowels and nothing that looks alike, so a code is easy to read aloud and never a word. */
const letters = "BCDFGHJKLMNPQRSTVWXZ";
const newCode = () => {
  const text = Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join("");
  return `${text.slice(0, 4)}-${text.slice(4)}`;
};
const live = and(isNull(deviceLogins.userId), gt(deviceLogins.expiresAt, sql`now()`));

/**
 * The program keeps a random text and shows a code. A person who is signed in
 * approves the code. Only then, and only once, the program trades its text for
 * a token. The code alone is worth nothing, so it may be seen by others.
 */
export function devicesModule(api: Api) {
  api.group("devices", contract.devices, {
    start: open(async ({ services, request }, { body }) => {
      await limit(services.system, `device/${request.ip}`, 20, 3600);
      const [row] = await services.system
        .insert(deviceLogins)
        .values({
          code: newCode(),
          name: body.name,
          proof: body.proof,
          address: request.ip,
          expiresAt: new Date(Date.now() + 600_000),
        })
        .returning();
      const { id, code, expiresAt } = row!;
      return {
        id,
        code,
        page: `${services.settings.HIRZ_URL}/device?code=${code}`,
        expiresAt: expiresAt.toISOString(),
        everySeconds: 2,
      };
    }),
    claim: open(async ({ services, request }, { params, body }) => {
      await limit(services.system, `claim/${params.device}`, 400, 600);
      const mine = and(
        eq(deviceLogins.id, params.device),
        eq(deviceLogins.proof, sha256(body.secret)),
        gt(deviceLogins.expiresAt, sql`now()`),
      );
      const [waiting] = await services.system.select().from(deviceLogins).where(mine);
      if (!waiting) throw notFound("The code");
      if (!waiting.userId) return { state: "waiting" as const, token: null, person: null, organization: null };
      const [row] = await services.system
        .delete(deviceLogins)
        .where(and(mine, isNotNull(deviceLogins.userId)))
        .returning();
      if (!row?.userId || !row.organizationId) throw notFound("The code");
      const person = await personById(services.system, row.userId);
      if (!person) throw notFound("The code");
      const token = newToken("hzp");
      const actor = {
        kind: "user" as const,
        principal: { kind: "user" as const, id: person.id },
        id: person.id,
        name: person.name,
        email: person.email,
        secondFactor: person.secondFactor,
        limits: null,
      };
      const organization = await inOrganization(services.app, row.organizationId, async (tx) => {
        // Between yes and now the person may have left.
        const own = await standing(tx, actor);
        if (!own) throw notFound("The code");
        await tx.insert(tokens).values({
          orgId: own.org.id,
          kind: "personal",
          principalKind: "user",
          principalId: person.id,
          name: row.name,
          hash: hashToken(token),
          hint: hintOf(token),
          expiresAt: new Date(Date.now() + (row.tokenDays ?? 90) * 86_400_000),
        });
        await record(tx, {
          orgId: own.org.id,
          actor,
          action: "tokens.create",
          outcome: "allowed",
          target: row.name,
          projectId: undefined,
          ip: request.ip,
          client: request.client,
          requestId: request.id,
          details: { device: true },
        });
        return { id: own.org.id, name: own.org.name };
      });
      return { state: "ready" as const, token, person: person.name, organization };
    }),
    find: async (ctx, { params }) => {
      await limit(ctx.services.system, `code/${ctx.actor.id}`, 30, 600);
      const [row] = await ctx.services.system
        .select()
        .from(deviceLogins)
        .where(and(eq(deviceLogins.code, params.code.toUpperCase()), live));
      if (!row) throw notFound("The code");
      return { id: row.id, name: row.name, address: row.address, createdAt: row.createdAt.toISOString() };
    },
    approve: async (ctx, { params, body }) => {
      if (!ctx.actor.sessionId || ctx.actor.assumedBy)
        throw new Refusal("not_allowed", "Say yes signed in to the dashboard as yourself.");
      const [row] = await ctx.services.system
        .update(deviceLogins)
        .set({ userId: ctx.actor.id, organizationId: ctx.org.id, tokenDays: body.days })
        .where(and(eq(deviceLogins.id, params.device), live))
        .returning();
      if (!row) throw notFound("The code");
      ctx.note({ target: row.name, address: row.address });
      return done;
    },
  });
}

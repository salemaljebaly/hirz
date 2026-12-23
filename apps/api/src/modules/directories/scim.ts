import { hashToken } from "@hirz/crypto";
import {
  directories,
  directoryPeople,
  groupMembers,
  groups,
  inOrganization,
  members,
  outer,
  type Transaction,
} from "@hirz/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Context as Http } from "hono";
import { z } from "zod";
import { isUuid } from "../../core/access";
import { Refusal } from "../../core/errors";
import { limit } from "../../core/limits";
import type { Api, Vars } from "../../core/server";
import { forget, keepAnOwner } from "../organizations";
import {
  type Directory,
  type DirectoryPerson,
  groupMark,
  letIn,
  makeGroup,
  note,
  personFor,
  removeGroup,
  sendAway,
  setPeople,
} from "./people";
import { patchResource, type Resource, read, readFilter, understand, WrongMessage } from "./resource";

const core = "urn:ietf:params:scim:schemas:core:2.0";
const messages = "urn:ietf:params:scim:api:messages:2.0";
const Patch = z.object({
  Operations: z
    .array(z.object({ op: z.string(), path: z.string().optional(), value: z.unknown().optional() }))
    .max(1000),
});
type Work = (tx: Transaction, directory: Directory, body: Resource) => Promise<unknown>;

/** SCIM 2.0 (RFC 7643 and 7644): another system tells who works here. */
export function scim(api: Api) {
  const { services } = api;
  const base = `${services.settings.HIRZ_URL}/scim/v2`;
  const answer = (c: Http<Vars>, body: unknown, status = 200) => {
    c.header("content-type", "application/scim+json");
    return body === undefined ? c.body(null, 204) : c.body(JSON.stringify(body), status as 200);
  };
  const problem = (c: Http<Vars>, status: number, detail: string, scimType?: string) =>
    answer(
      c,
      { schemas: [`${messages}:Error`], status: String(status), detail, ...(scimType && { scimType }) },
      status,
    );

  /** One message: who sent it, one transaction, and an answer in the words of SCIM. */
  const on = (method: string, path: string, action: string | null, work: (c: Http<Vars>) => Work, status = 200) =>
    api.http.on(method, `/scim/v2${path}`, async (c) => {
      const { ip, id: requestId } = c.get("info");
      const token = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
      const [directory] = token
        ? await services.system
            .select()
            .from(directories)
            .where(and(eq(directories.tokenHash, hashToken(token)), eq(directories.kind, "scim")))
        : [];
      if (!directory) {
        await limit(services.system, `scim/${ip}`, 60, 600);
        return problem(c, 401, "Send the token of this directory.");
      }
      const later: (() => Promise<unknown>)[] = [];
      try {
        const text = await c.req.text();
        const body = text ? JSON.parse(text) : {};
        const result = await inOrganization(services.app, directory.orgId, async (tx) => {
          c.set("later" as never, later as never);
          const result = (await work(c)(tx, directory, body)) as Resource | undefined;
          if (action)
            await note(tx, directory, {
              action,
              target: String(
                read(result ?? {}, "userName") ?? read(result ?? {}, "displayName") ?? c.req.param("id") ?? "",
              ),
              ip,
              requestId,
            });
          return result;
        });
        for (const step of later) await step();
        await services.system
          .update(directories)
          .set({ lastSeenAt: new Date() })
          .where(eq(directories.id, directory.id));
        return answer(c, result, status);
      } catch (error) {
        if (error instanceof WrongMessage) return problem(c, 400, error.message, error.scimType);
        if (error instanceof SyntaxError) return problem(c, 400, "This is not JSON.", "invalidSyntax");
        if (error instanceof z.ZodError) return problem(c, 400, "This message is not understood.", "invalidSyntax");
        if (error instanceof Refusal)
          return problem(c, error.status, error.message, error.code === "already_exists" ? "uniqueness" : undefined);
        throw error;
      }
    });
  const later = (c: Http<Vars>) => c.get("later" as never) as (() => Promise<unknown>)[];

  // People
  const personOf = async (tx: Transaction, directory: Directory, id: string) => {
    const [row] = isUuid(id)
      ? await tx
          .select()
          .from(directoryPeople)
          .where(and(eq(directoryPeople.directoryId, directory.id), eq(directoryPeople.id, id)))
          .for("update")
      : [];
    if (!row) throw new Refusal("not_found", "There is no such person.");
    return row;
  };
  const showPeople = async (tx: Transaction, directory: Directory, rows: DirectoryPerson[]) => {
    const theirs = rows.length
      ? await tx
          .select({ userId: groupMembers.principalId, id: groups.id, name: groups.name })
          .from(groupMembers)
          .innerJoin(groups, eq(groups.id, groupMembers.groupId))
          .where(
            and(
              inArray(
                groupMembers.principalId,
                rows.map((r) => r.userId),
              ),
              sql`${groups.externalId} like ${`${groupMark(directory, "")}%`}`,
            ),
          )
      : [];
    return rows.map((row) => ({
      schemas: [`${core}:User`],
      ...row.resource,
      id: row.id,
      userName: row.userName,
      ...(row.externalId && { externalId: row.externalId }),
      active: row.active,
      groups: theirs
        .filter((g) => g.userId === row.userId)
        .map((g) => ({ value: g.id, display: g.name, $ref: `${base}/Groups/${g.id}` })),
      meta: {
        resourceType: "User",
        created: row.createdAt.toISOString(),
        lastModified: row.updatedAt.toISOString(),
        location: `${base}/Users/${row.id}`,
      },
    }));
  };
  const attributesOf = (userId: string, attributes: Record<string, string>) =>
    sql`update members set attributes = attributes || ${JSON.stringify(attributes)}::jsonb where user_id = ${userId}`;
  /** Brings the person here in line with what the directory says now. */
  const write = async (
    c: Http<Vars>,
    tx: Transaction,
    directory: Directory,
    old: DirectoryPerson,
    resource: Resource,
  ) => {
    const { attributes, active, userName, externalId } = understand(resource);
    if (!userName) throw new WrongMessage("invalidValue", "userName is needed.");
    const [row] = await tx
      .update(directoryPeople)
      .set({ userName, externalId, active, resource: withoutOurs(resource), updatedAt: new Date() })
      .where(eq(directoryPeople.id, old.id))
      .returning();
    if (active && !old.active) await letIn(tx, services, directory, old.userId);
    if (!active && old.active) later(c).push(await sendAway(tx, services, old.userId));
    if (active) await tx.execute(attributesOf(old.userId, attributes));
    return (await showPeople(tx, directory, [row!]))[0];
  };
  /** Both kinds are listed the same way: a page by number, counted from one. */
  const page = (_c: Http<Vars>, total: number, items: unknown[], start: number) => ({
    schemas: [`${messages}:ListResponse`],
    totalResults: total,
    startIndex: start,
    itemsPerPage: items.length,
    Resources: items,
  });
  const range = (c: Http<Vars>) => {
    const number = (name: string, usual: number) => {
      const value = Number(c.req.query(name) ?? usual);
      return Number.isInteger(value) ? value : usual;
    };
    return { start: Math.max(1, number("startIndex", 1)), count: Math.min(200, Math.max(0, number("count", 100))) };
  };

  on("GET", "/Users", null, (c) => async (tx, directory) => {
    const { start, count } = range(c);
    const filter = readFilter(c.req.query("filter"));
    const columns: Record<string, ReturnType<typeof sql>> = {
      username: sql`lower(${directoryPeople.userName})`,
      externalid: sql`lower(${directoryPeople.externalId})`,
      id: sql`${directoryPeople.id}::text`,
      emails: sql`(select lower(email) from auth."user" where id::text = ${outer(directoryPeople.userId)})`,
    };
    const column = filter && columns[filter.attribute.replace(/\.value$/, "")];
    if (filter && !column) throw new WrongMessage("invalidFilter", "People are not found by this attribute.");
    const where = and(
      eq(directoryPeople.directoryId, directory.id),
      filter && sql`${column} = ${filter.value.toLowerCase()}`,
    );
    const rows = await tx
      .select()
      .from(directoryPeople)
      .where(where)
      .orderBy(asc(directoryPeople.id))
      .limit(count)
      .offset(start - 1);
    return page(c, await tx.$count(directoryPeople, where), await showPeople(tx, directory, rows), start);
  });
  on(
    "GET",
    "/Users/:id",
    null,
    (c) => async (tx, directory) =>
      (await showPeople(tx, directory, [await personOf(tx, directory, c.req.param("id")!)]))[0],
  );
  on(
    "POST",
    "/Users",
    "directories.addPerson",
    (c) => async (tx, directory, body) => {
      const { userName, email, name, active, externalId, attributes } = understand(body);
      if (!userName) throw new WrongMessage("invalidValue", "userName is needed.");
      const userId = await personFor(tx, services, email, name);
      const [row] = await tx
        .insert(directoryPeople)
        .values({
          orgId: directory.orgId,
          directoryId: directory.id,
          userId,
          userName,
          externalId,
          active,
          resource: withoutOurs(body),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new Refusal("already_exists", "This person is already here.");
      if (active) {
        await letIn(tx, services, directory, userId);
        await tx.execute(attributesOf(userId, attributes));
      } else later(c).push(await sendAway(tx, services, userId));
      return (await showPeople(tx, directory, [row]))[0];
    },
    201,
  );
  on(
    "PUT",
    "/Users/:id",
    "directories.changePerson",
    (c) => async (tx, directory, body) =>
      write(c, tx, directory, await personOf(tx, directory, c.req.param("id")!), body),
  );
  on("PATCH", "/Users/:id", "directories.changePerson", (c) => async (tx, directory, body) => {
    const old = await personOf(tx, directory, c.req.param("id")!);
    const now = {
      ...old.resource,
      userName: old.userName,
      active: old.active,
      ...(old.externalId && { externalId: old.externalId }),
    };
    return write(c, tx, directory, old, patchResource(now, Patch.parse(body).Operations));
  });
  on("DELETE", "/Users/:id", "directories.removePerson", (c) => async (tx, directory) => {
    const row = await personOf(tx, directory, c.req.param("id")!);
    const [member] = await tx.select().from(members).where(eq(members.userId, row.userId));
    if (member?.role === "owner") await keepAnOwner(tx, member.id);
    later(c).push(await sendAway(tx, services, row.userId));
    await forget({ tx }, row.userId);
    await tx.delete(directoryPeople).where(eq(directoryPeople.id, row.id));
  });

  // Groups
  const groupOf = async (tx: Transaction, directory: Directory, id: string) => {
    const [row] = isUuid(id)
      ? await tx
          .select()
          .from(groups)
          .where(and(eq(groups.id, id), sql`${groups.externalId} like ${`${groupMark(directory, "")}%`}`))
          .for("update")
      : [];
    if (!row) throw new Refusal("not_found", "There is no such group.");
    return row;
  };
  type Group = typeof groups.$inferSelect;
  const inGroup = (tx: Transaction, directory: Directory, group: Group) =>
    tx
      .select({ value: directoryPeople.id, display: directoryPeople.userName, userId: directoryPeople.userId })
      .from(groupMembers)
      .innerJoin(
        directoryPeople,
        and(eq(directoryPeople.userId, groupMembers.principalId), eq(directoryPeople.directoryId, directory.id)),
      )
      .where(eq(groupMembers.groupId, group.id))
      .orderBy(asc(directoryPeople.id));
  const showGroup = async (c: Http<Vars>, tx: Transaction, directory: Directory, group: Group) => {
    const externalId = group.externalId!.slice(groupMark(directory, "").length);
    const small = /(^|,)\s*members\s*(,|$)/i.test(c.req.query("excludedAttributes") ?? "");
    return {
      schemas: [`${core}:Group`],
      id: group.id,
      ...(externalId && { externalId }),
      displayName: group.name,
      ...(!small && {
        members: (await inGroup(tx, directory, group)).map(({ value, display }) => ({
          value,
          display,
          $ref: `${base}/Users/${value}`,
        })),
      }),
      meta: { resourceType: "Group", created: group.createdAt.toISOString(), location: `${base}/Groups/${group.id}` },
    };
  };
  const writeGroup = async (tx: Transaction, directory: Directory, group: Group, resource: Resource) => {
    const name = String(read(resource, "displayName") ?? group.name).trim();
    const externalId = groupMark(directory, String(read(resource, "externalId") ?? ""));
    const [row] = await tx.update(groups).set({ name, externalId }).where(eq(groups.id, group.id)).returning();
    const ids = ((read(resource, "members") as Resource[] | undefined) ?? [])
      .map((m) => String(read(m, "value")))
      .filter(isUuid);
    const people = ids.length
      ? await tx
          .select({ userId: directoryPeople.userId })
          .from(directoryPeople)
          .where(and(eq(directoryPeople.directoryId, directory.id), inArray(directoryPeople.id, ids)))
      : [];
    await setPeople(
      tx,
      directory.orgId,
      group.id,
      people.map((p) => p.userId),
    );
    return row!;
  };
  on("GET", "/Groups", null, (c) => async (tx, directory) => {
    const { start, count } = range(c);
    const filter = readFilter(c.req.query("filter"));
    const columns: Record<string, ReturnType<typeof sql>> = {
      displayname: sql`lower(${groups.name})`,
      externalid: sql`lower(substr(${groups.externalId}, ${groupMark(directory, "").length + 1}))`,
      id: sql`${groups.id}::text`,
    };
    const column = filter && columns[filter.attribute];
    if (filter && !column) throw new WrongMessage("invalidFilter", "Groups are not found by this attribute.");
    const where = and(
      sql`${groups.externalId} like ${`${groupMark(directory, "")}%`}`,
      filter && sql`${column} = ${filter.value.toLowerCase()}`,
    );
    const rows = await tx
      .select()
      .from(groups)
      .where(where)
      .orderBy(asc(groups.id))
      .limit(count)
      .offset(start - 1);
    const items: unknown[] = [];
    for (const row of rows) items.push(await showGroup(c, tx, directory, row));
    return page(c, await tx.$count(groups, where), items, start);
  });
  on(
    "GET",
    "/Groups/:id",
    null,
    (c) => async (tx, directory) => showGroup(c, tx, directory, await groupOf(tx, directory, c.req.param("id")!)),
  );
  on(
    "POST",
    "/Groups",
    "directories.addGroup",
    (c) => async (tx, directory, body) => {
      const name = String(read(body, "displayName") ?? "").trim();
      if (!name) throw new WrongMessage("invalidValue", "displayName is needed.");
      const [other] = await tx
        .select({ id: groups.id })
        .from(groups)
        .where(and(eq(groups.name, name), sql`${groups.externalId} like ${`${groupMark(directory, "")}%`}`));
      if (other) throw new Refusal("already_exists", "This group is already here.");
      const group = await makeGroup(tx, directory, String(read(body, "externalId") ?? ""), name);
      return showGroup(c, tx, directory, await writeGroup(tx, directory, group, body));
    },
    201,
  );
  on("PUT", "/Groups/:id", "directories.changeGroup", (c) => async (tx, directory, body) => {
    const group = await groupOf(tx, directory, c.req.param("id")!);
    return showGroup(c, tx, directory, await writeGroup(tx, directory, group, body));
  });
  on("PATCH", "/Groups/:id", "directories.changeGroup", (c) => async (tx, directory, body) => {
    const group = await groupOf(tx, directory, c.req.param("id")!);
    const now = {
      displayName: group.name,
      externalId: group.externalId!.slice(groupMark(directory, "").length),
      members: (await inGroup(tx, directory, group)).map(({ value }) => ({ value })),
    };
    return showGroup(
      c,
      tx,
      directory,
      await writeGroup(tx, directory, group, patchResource(now, Patch.parse(body).Operations)),
    );
  });
  on(
    "DELETE",
    "/Groups/:id",
    "directories.removeGroup",
    (c) => async (tx, directory) => removeGroup(tx, (await groupOf(tx, directory, c.req.param("id")!)).id),
  );

  // What we can do, for those that ask first.
  on("GET", "/ServiceProviderConfig", null, () => async () => ({
    schemas: [`${core}:ServiceProviderConfig`],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{ type: "oauthbearertoken", name: "Token", description: "The token of the directory" }],
  }));
  const kinds = [
    { id: "User", endpoint: "/Users" },
    { id: "Group", endpoint: "/Groups" },
  ];
  on("GET", "/ResourceTypes", null, (c) => async () => {
    const items = kinds.map(({ id, endpoint }) => ({
      schemas: [`${core}:ResourceType`],
      id,
      name: id,
      endpoint,
      schema: `${core}:${id}`,
    }));
    return page(c, items.length, items, 1);
  });
  const attribute = (name: string, type = "string", multiValued = false) => ({
    name,
    type,
    multiValued,
    required: false,
  });
  on("GET", "/Schemas", null, (c) => async () => {
    const items = [
      {
        id: `${core}:User`,
        name: "User",
        attributes: [
          { ...attribute("userName"), required: true, uniqueness: "server" },
          attribute("externalId"),
          attribute("displayName"),
          attribute("name", "complex"),
          attribute("emails", "complex", true),
          attribute("active", "boolean"),
        ],
      },
      {
        id: `${core}:Group`,
        name: "Group",
        attributes: [{ ...attribute("displayName"), required: true }, attribute("members", "complex", true)],
      },
    ];
    return page(c, items.length, items, 1);
  });
}
/** These are ours to say, whatever they send. */
const withoutOurs = (resource: Resource) =>
  Object.fromEntries(
    Object.entries(resource).filter(([key]) => !["id", "meta", "groups", "password"].includes(key.toLowerCase())),
  );

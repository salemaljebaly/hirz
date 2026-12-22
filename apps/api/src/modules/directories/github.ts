import type { directorySettings } from "@hirz/contracts";
import { directories, groups, inOrganization, members } from "@hirz/db";
import { ask, type Fetch, soon } from "@hirz/providers";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Services } from "../../core/context";
import { openHidden } from "../../core/hidden";
import { type Directory, groupMark, makeGroup, note, removeGroup, setPeople } from "./people";

type Settings = z.output<typeof directorySettings.github>;
type Team = { id: number; slug: string; name: string };

async function all<T>(send: Fetch, settings: Settings, path: string): Promise<T[]> {
  const found: T[] = [];
  for (let page = 1; ; page++) {
    const url = `${settings.address.replace(/\/$/, "")}${path}?per_page=100&page=${page}`;
    const items = await ask<T[]>("GitHub", () =>
      send(url, {
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "hirz",
        },
        signal: soon(),
      }),
    );
    found.push(...items);
    if (items.length < 100) return found;
  }
}

/**
 * Teams become groups. Everything is read first and written after, so an
 * answer that is cut off changes nothing. People are matched by the GitHub
 * account they signed in with, never by a name that somebody else can take.
 */
export async function syncTeams(services: Services, directory: Directory) {
  try {
    const hidden = await inOrganization(services.app, directory.orgId, (tx) =>
      openHidden(services, tx, directory.orgId, directory),
    );
    const settings = { ...directory.settings, ...hidden } as Settings;
    const organization = `/orgs/${encodeURIComponent(settings.organization)}`;
    const teams = (await all<Team>(services.send, settings, `${organization}/teams`)).filter(
      ({ slug }) => !settings.teams.length || settings.teams.includes(slug),
    );
    const inside = new Map<number, string[]>();
    for (const team of teams) {
      const people = await all<{ id: number }>(
        services.send,
        settings,
        `${organization}/teams/${encodeURIComponent(team.slug)}/members`,
      );
      inside.set(
        team.id,
        people.map((p) => String(p.id)),
      );
    }
    const accounts = [...new Set([...inside.values()].flat())];
    const { rows } = accounts.length
      ? await services.system.execute<{ account: string; user: string }>(
          sql`select "accountId" as account, "userId"::text as "user" from auth."account" where "providerId" = 'github' and "accountId" in ${accounts}`,
        )
      : { rows: [] };
    const known = new Map(rows.map((r) => [r.account, r.user]));
    await inOrganization(services.app, directory.orgId, async (tx) => {
      const users = [...known.values()];
      const here = users.length
        ? new Set(
            (await tx.select({ id: members.userId }).from(members).where(inArray(members.userId, users))).map(
              (m) => m.id,
            ),
          )
        : new Set<string>();
      const mark = groupMark(directory, "");
      const before = await tx
        .select()
        .from(groups)
        .where(sql`${groups.externalId} like ${`${mark}%`}`);
      const changes = { added: 0, removed: 0, groups: teams.length };
      for (const team of teams) {
        let group = before.find((g) => g.externalId === groupMark(directory, String(team.id)));
        if (!group) group = await makeGroup(tx, directory, String(team.id), team.name);
        else if (group.name !== team.name)
          await tx.update(groups).set({ name: team.name }).where(eq(groups.id, group.id));
        const wanted = inside.get(team.id)!.flatMap((account) => known.get(account) ?? []);
        const { added, removed } = await setPeople(
          tx,
          directory.orgId,
          group.id,
          wanted.filter((id) => here.has(id)),
        );
        changes.added += added;
        changes.removed += removed;
      }
      const left = new Set(teams.map((team) => groupMark(directory, String(team.id))));
      for (const group of before) if (!left.has(group.externalId!)) await removeGroup(tx, group.id);
      await tx
        .update(directories)
        .set({ lastSeenAt: new Date(), lastError: null })
        .where(eq(directories.id, directory.id));
      await note(tx, directory, { action: "directories.sync", target: directory.name, details: changes });
    });
  } catch (error) {
    const lastError = error instanceof Error ? error.message.slice(0, 300) : "It failed.";
    await services.system.update(directories).set({ lastError }).where(eq(directories.id, directory.id));
    throw error;
  }
}

export async function syncDirectories(services: Services, { id }: { id?: string } = {}) {
  const rows = await services.system
    .select()
    .from(directories)
    .where(and(eq(directories.kind, "github"), id ? eq(directories.id, id) : undefined));
  for (const directory of rows)
    await syncTeams(services, directory).catch((error) =>
      services.log.warn("The teams of a directory could not be read", { directory: directory.id, error }),
    );
}

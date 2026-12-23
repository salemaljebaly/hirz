import { type AgentServiceKind, agentServiceKinds, Source } from "@hirz/contracts";
import type { agentServices } from "@hirz/db";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import { dynamicNamed } from "../dynamic/held";
import { environmentOf } from "../secrets/places";
import { folderName, Reader, watched } from "../secrets/read";

export type ServiceRow = typeof agentServices.$inferSelect;
export type Settings<K extends AgentServiceKind> = (typeof agentServiceKinds)[K]["settings"]["_output"];
export const settingsOf = <K extends AgentServiceKind>(kind: K, settings: unknown) =>
  agentServiceKinds[kind].settings.parse(settings) as Settings<K>;

/** Every place that the settings of a service point at. */
export function sourcesIn(value: unknown): Source[] {
  if (Array.isArray(value)) return value.flatMap(sourcesIn);
  if (typeof value !== "object" || value === null) return [];
  const source = Source.safeParse(value);
  return source.success ? [source.data] : Object.values(value).flatMap(sourcesIn);
}
export const nameOf = (source: Source) =>
  "secret" in source
    ? `${folderName(source)}${source.path === "/" ? "" : "/"}${source.secret}`
    : `${source.dynamic}.${source.part}`;

/**
 * Whoever sets a service up lets agents use its credentials, and could send
 * them to a server of their own. So they have to be allowed to read each one.
 * The answer is the folders that the values come from. Later values from
 * other folders are not used, whatever somebody makes them refer to.
 */
export async function needSources(ctx: Context, settings: unknown): Promise<string[]> {
  const reads = new Set<string>();
  const reader = new Reader(
    watched(ctx, (from, place, action) => {
      if (action !== "secrets.read") return;
      ctx.project.need(action, place);
      reads.add(from);
    }),
  );
  for (const source of sourcesIn(settings)) {
    if ("dynamic" in source) {
      const { row, environment } = await dynamicNamed(ctx, source.dynamic);
      const place = { environment, path: row.path };
      ctx.project.need("dynamic.lease", place);
      reads.add(folderName(place));
    } else
      await reader.value(await reader.named(await environmentOf(ctx, source.environment), source.path, source.secret));
  }
  return [...reads];
}
/** Values for a session, from the folders that were allowed when the service was set up. */
export function readerFor(ctx: Context, reads: string[], { personal = true } = {}) {
  return new Reader(
    watched(ctx, (from, _, action) => {
      if (action === "secrets.read" && !reads.includes(from))
        throw new Refusal("not_allowed", `It would now use a value from ${from}. Somebody has to save this again.`);
    }),
    // The person whose agent it is may have a value of their own there.
    { personal, check: true },
  );
}

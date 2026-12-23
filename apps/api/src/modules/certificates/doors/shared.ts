import { BadRequest } from "@hirz/certificates";
import type { Context as Http } from "hono";
import type { Services } from "../../../core/context";
import { Refusal } from "../../../core/errors";
import { limit } from "../../../core/limits";
import type { Vars } from "../../../core/server";
import { pemsIn } from "../authorities";
import type { Visit } from "../clients";
import { authorityFor } from "../issue";
import { chainOf } from "../orders";

export const callerOf = (c: Http<Vars>, action?: string) => ({
  ip: c.get("info").ip,
  client: c.req.header("user-agent")?.slice(0, 200) ?? null,
  ...(action && { action }),
});
export const slowly = (services: Services, c: Http<Vars>, door: string) =>
  limit(services.system, `${door}/${c.get("info").ip}`, 600, 60);
/** The password of HTTP Basic. The name beside it says nothing: the address already tells which client it is. */
export function passwordOf(c: Http) {
  const [, given] = /^basic\s+(\S+)$/i.exec(c.req.header("authorization") ?? "") ?? [];
  const text = given && Buffer.from(given, "base64").toString();
  return text?.includes(":") ? text.slice(text.indexOf(":") + 1) : undefined;
}
/** Something that the caller can change, in a sentence. Everything else is a mistake of ours. */
export const sentenceOf = (error: unknown) =>
  error instanceof BadRequest || error instanceof Refusal ? error.message : undefined;
/** Itself first, then everybody above it. */
export async function authoritiesOf(visit: Visit) {
  const authority = await authorityFor(visit.ctx, visit.profile);
  if (!("facts" in authority)) return { all: authority.above.map(({ pem }) => pem) };
  // It tells who stands above it only together with a certificate.
  const all = pemsIn(await chainOf(visit.ctx.tx, authority.row.id));
  if (!all.length)
    throw new Refusal("conflict", `Who stands above ${authority.row.name} is known once it has signed something.`);
  return { all };
}

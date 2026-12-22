import { Resolver } from "node:dns/promises";
import type { Services } from "../../core/context";

/** Asks public name servers directly, so an old answer kept nearby does not count. */
export async function findTxt({ settings }: Services, name: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  if (settings.HIRZ_NAME_SERVERS.length) resolver.setServers(settings.HIRZ_NAME_SERVERS);
  try {
    return (await resolver.resolveTxt(name)).map((parts) => parts.join(""));
  } catch {
    return [];
  }
}

import { Resolver } from "node:dns/promises";
import type { DnsRecord } from "@hirz/providers";
import type { Services } from "../../core/context";

const patience = { timeout: 3000, tries: 2 };
const none = () => [] as string[];
const unique = <T>(list: T[]) => [...new Set(list)];

function near({ settings }: Services) {
  const resolver = new Resolver(patience);
  if (settings.HIRZ_NAME_SERVERS.length) resolver.setServers(settings.HIRZ_NAME_SERVERS);
  return resolver;
}
/**
 * Asks those who know a name themselves. A server nearby may still remember
 * for an hour that there was nothing.
 */
async function known(services: Services, name: string) {
  const resolver = near(services);
  if (services.settings.HIRZ_NAME_SERVERS.length) return resolver;
  const parts = name.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const servers = await resolver.resolveNs(parts.slice(i).join(".")).catch(none);
    const addresses = (await Promise.all(servers.slice(0, 4).map((one) => resolver.resolve4(one).catch(none)))).flat();
    if (!addresses.length) continue;
    const own = new Resolver(patience);
    own.setServers(unique(addresses));
    // Where nothing may go out to other name servers, the one nearby has to do.
    const answers = await own.resolveSoa(parts.slice(i).join(".")).then(
      () => true,
      () => false,
    );
    return answers ? own : resolver;
  }
  return resolver;
}
/** Where the records for a name belong. Many send this one name on to a zone that a program may write to. */
export async function placeInDns(services: Services, name: string) {
  let at = name;
  for (let hops = 0; hops < 8; hops++) {
    const [next] = await (await known(services, at)).resolveCname(at).catch(none);
    if (!next) break;
    at = next.toLowerCase().replace(/\.$/, "");
  }
  return at;
}
export async function isVisible(services: Services, { name, type, value }: DnsRecord): Promise<boolean> {
  if (type === "CNAME") {
    const there = await (await known(services, name)).resolveCname(name).catch(none);
    return there.some((one) => one.toLowerCase().replace(/\.$/, "") === value.toLowerCase());
  }
  const at = await placeInDns(services, name);
  const there = await (await known(services, at)).resolveTxt(at).catch(() => []);
  return there.some((parts) => parts.join("") === value);
}

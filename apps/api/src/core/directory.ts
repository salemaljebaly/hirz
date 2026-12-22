import { connect } from "node:net";
import { connect as connectSecurely } from "node:tls";
import type { Settings } from "@hirz/config";
import { Client, type Entry, ResultCodeError } from "ldapts";
import { Refusal } from "./errors";
import { outsideAddresses } from "./outside";

export type Directory = {
  url: string;
  startTls: boolean;
  ca?: string | undefined;
  bindDn: string;
  bindPassword: string;
  base: string;
  filter: string;
};
/** RFC 4515: what somebody types can only ever be a value, never a part of the question. */
export const escapeFilter = (text: string) =>
  text.replace(/[\\*()\0/]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
export const listed = (value: Entry[string] | undefined): string[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).map((one) =>
    Buffer.isBuffer(one) ? one.toString("hex") : String(one),
  );
/** Active Directory's lasting name of an entry is bytes, not text. */
const binary = ["objectGUID"];

/**
 * Asks a directory who somebody is, and lets it check the password. Nothing
 * comes back for a wrong password, an unknown name, or a name that fits two.
 */
export async function askDirectory(
  settings: Settings,
  directory: Directory,
  user: string,
  password: string,
  groups?: { base: string; filter: string },
): Promise<{ dn: string; entry: Entry; groups: { dn: string; name: string }[] } | undefined> {
  // A directory says yes to an empty password: it takes it for a guest.
  if (!password || !user.trim()) return;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what is looked for
  if (/[\0-\x1f\x7f]/.test(user)) return;
  const url = new URL(directory.url);
  const secure = url.protocol === "ldaps:" || directory.startTls;
  if (!secure && !settings.HIRZ_ALLOW_PRIVATE_TARGETS)
    throw new Refusal("not_allowed", "Use ldaps:// or StartTLS. Without them the password travels in the open.");
  const [address] = await outsideAddresses(url.hostname, settings);
  const tls = { servername: url.hostname, ...(directory.ca && { ca: directory.ca }) };
  const open = async <T>(work: (client: Client) => Promise<T>) => {
    const client = new Client({
      url: directory.url,
      timeout: 10_000,
      connectTimeout: 5_000,
      ...(url.protocol === "ldaps:" && {
        tlsOptions: tls,
        createSecureConnection: ((port: number) =>
          connectSecurely({ ...tls, port: Number(port), host: address! })) as typeof connectSecurely,
      }),
      createConnection: ((port: number) => connect({ port: Number(port), host: address! })) as typeof connect,
    });
    try {
      if (directory.startTls) await client.startTLS(tls);
      return await work(client);
    } finally {
      await client.unbind().catch(() => {});
    }
  };
  const fill = (filter: string, values: Record<string, string>) =>
    filter.replace(/\{\{(\w+)\}\}/g, (_, name: string) => escapeFilter(values[name] ?? ""));
  const found = await open(async (client) => {
    await client.bind(directory.bindDn, directory.bindPassword);
    const { searchEntries } = await client.search(directory.base, {
      scope: "sub",
      filter: fill(directory.filter, { user }),
      sizeLimit: 2,
      attributes: ["*", "+"],
      explicitBufferAttributes: binary,
    });
    const [entry] = searchEntries;
    if (!entry || searchEntries.length !== 1) return;
    const teams = groups
      ? (
          await client.search(groups.base, {
            scope: "sub",
            filter: fill(groups.filter, { user, dn: entry.dn }),
            attributes: ["cn"],
          })
        ).searchEntries.map((group) => ({ dn: group.dn, name: listed(group.cn)[0] ?? group.dn }))
      : [];
    return { dn: entry.dn, entry, groups: teams };
  }).catch((error) => {
    // Two entries fit, so the directory stopped at the limit. Which one it is cannot be known.
    if (error instanceof ResultCodeError && error.code === 4) return undefined;
    throw new Refusal("provider_failed", "The directory cannot be asked right now.", { reason: error.name });
  });
  if (!found) return;
  const right = await open((client) =>
    client.bind(found.dn, password).then(
      () => true,
      (error) => {
        if (error instanceof ResultCodeError) return false;
        throw new Refusal("provider_failed", "The directory cannot be asked right now.");
      },
    ),
  );
  return right ? found : undefined;
}

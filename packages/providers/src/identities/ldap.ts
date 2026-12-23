import { connect } from "node:net";
import { connect as connectSecurely } from "node:tls";
import type { ConnectionSettings } from "@hirz/contracts";
import { Attribute, Change, Client, EqualityFilter, ResultCodeError } from "ldapts";
import { issuing, rotating } from "../credentials";
import { fromDriver, type Reach } from "../databases/sql";
import { type Fetch, ProviderError } from "../http";

const title = "LDAP";
export function ldapConnection(settings: ConnectionSettings<"ldap">, _send: Fetch, reach: Reach) {
  const url = new URL(settings.url);
  const secure = url.protocol === "ldaps:";
  const as = async <T>(dn: string, password: string, work: (client: Client) => Promise<T>): Promise<T> => {
    const at = await reach(url.hostname, Number(url.port || (secure ? 636 : 389)));
    const tls = { servername: url.hostname, ...(settings.ca && { ca: settings.ca }) };
    const client = new Client({
      url: settings.url,
      timeout: 15_000,
      connectTimeout: 10_000,
      ...(secure && {
        tlsOptions: tls,
        createSecureConnection: (() => connectSecurely({ ...tls, ...at })) as unknown as typeof connectSecurely,
      }),
      createConnection: (() => connect(at)) as unknown as typeof connect,
    });
    try {
      await client.bind(dn, password);
      return await work(client);
    } catch (error) {
      // ERROR_GEN_FAILURE, which would help nobody.
      if (!secure && error instanceof ResultCodeError && error.message.includes("0000001F"))
        throw new ProviderError(title, 400, "tls", "Active Directory takes a password only over ldaps://.");
      throw fromDriver(title, error, (code) => code === "49", [password, settings.password]);
    } finally {
      await client.unbind().catch(() => undefined);
    }
  };
  return {
    as: <T>(work: (client: Client) => Promise<T>) => as(settings.bindDn, settings.password, work),
    url: settings.url,
    signIn: (dn: string, password: string) => as(dn, password, async () => undefined),
    check: () => as(settings.bindDn, settings.password, async () => settings.bindDn),
  };
}
type Ldap = ReturnType<typeof ldapConnection>;

const orNot =
  (...codes: number[]) =>
  (error: unknown) => {
    if (!(error instanceof ResultCodeError && codes.includes(error.code))) throw error;
  };
const [noSuchAttribute, alreadyThere, noSuchObject] = [16, 20, 32];
/** Active Directory takes a password only in quotes and in this encoding. */
const unicode = (password: string) => Buffer.from(`"${password}"`, "utf16le");
/** RFC 3062. The server hides the password the way it is set up to. */
const setPassword = (client: Client, dn: string, password: string) => {
  const piece = (tag: number, body: Buffer) =>
    Buffer.concat([
      Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 0x82, body.length >> 8, body.length & 255]),
      body,
    ]);
  const body = piece(0x30, Buffer.concat([piece(0x80, Buffer.from(dn)), piece(0x82, Buffer.from(password))]));
  return client.exop("1.3.6.1.4.1.4203.1.11.1", body);
};
/** In Active Directory somebody may also be named the way they sign in, such as app@corp.example.com. */
async function entryOf(client: Client, name: string) {
  if (name.includes("=")) return name;
  const top = await client.search("", { scope: "base", attributes: ["defaultNamingContext"] });
  const { searchEntries } = await client.search(String(top.searchEntries[0]?.defaultNamingContext), {
    filter: new EqualityFilter({ attribute: "userPrincipalName", value: name }),
    attributes: ["dn"],
  });
  if (searchEntries.length === 1) return searchEntries[0]!.dn;
  throw new ProviderError(title, 404, "not_found", `${title} knows nobody who signs in as ${name}.`);
}
const write = async (
  client: Client,
  type: "openldap" | "active-directory",
  dn: string,
  password: string,
): Promise<unknown> =>
  type === "openldap"
    ? setPassword(client, dn, password)
    : client.modify(
        await entryOf(client, dn),
        new Change({
          operation: "replace",
          modification: new Attribute({ type: "unicodePwd", values: [unicode(password)] }),
        }),
      );
/** Hundreds of nanoseconds since the year 1601. */
const fileTime = (date: Date) => String((BigInt(date.getTime()) + 11_644_473_600_000n) * 10_000n);

export const ldapDynamic = issuing<Ldap, "ldap">("ldap", {
  // A name for signing in to Windows has at most 20 letters.
  naming: { length: 20 },
  issuer({ as, url }, { type, base, groups, attributes }) {
    const windows = type === "active-directory";
    const dnOf = (name: string) => `${windows ? "cn" : "uid"}=${name},${base}`;
    const member = (operation: "add" | "delete", dn: string) =>
      new Change({ operation, modification: new Attribute({ type: "member", values: [dn] }) });
    return {
      issue: ({ name, password, until }) =>
        as(async (client) => {
          const dn = dnOf(name);
          await client.add(dn, {
            ...(windows
              ? {
                  objectClass: ["top", "person", "organizationalPerson", "user"],
                  cn: name,
                  sAMAccountName: name,
                  unicodePwd: unicode(password),
                  // An ordinary account that is on.
                  userAccountControl: "512",
                  accountExpires: fileTime(until),
                }
              : {
                  objectClass: ["top", "person", "organizationalPerson", "inetOrgPerson"],
                  cn: name,
                  sn: name,
                  uid: name,
                }),
            ...attributes,
          } as never);
          if (!windows) await setPassword(client, dn, password);
          for (const group of groups) await client.modify(group, member("add", dn)).catch(orNot(alreadyThere));
          return { fields: { url, dn, username: name, password } };
        }),
      ...(windows && {
        renew: ({ name }: { name: string }, until: Date) =>
          as((client) =>
            client.modify(
              dnOf(name),
              new Change({
                operation: "replace",
                modification: new Attribute({ type: "accountExpires", values: [fileTime(until)] }),
              }),
            ),
          ),
      }),
      remove: ({ name }) =>
        as(async (client) => {
          const dn = dnOf(name);
          await client.del(dn).catch(orNot(noSuchObject));
          // Not every server keeps its groups in order by itself.
          for (const group of groups)
            await client.modify(group, member("delete", dn)).catch(orNot(noSuchAttribute, noSuchObject, 53));
        }),
    };
  },
});
export const ldapRotation = rotating<Ldap, "ldap-password">("ldap-password", {
  rotor: ({ as, signIn }, { type }) => ({
    how: "turns",
    set: (dn, password) => as((client) => write(client, type, dn, password)),
    check: signIn,
    fields: (dn, password) => ({ dn, password }),
  }),
});

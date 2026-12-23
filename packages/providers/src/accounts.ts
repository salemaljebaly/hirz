import type { AccountSearchKind, FoundAccount } from "@hirz/contracts";
import type { Client, Entry } from "ldapts";
import type { z } from "zod";
import type { mongoConnection } from "./databases/mongodb";
import type { Row, SqlService } from "./databases/sql";
import { ProviderError } from "./http";
import type { ldapConnection } from "./identities/ldap";
import type { Server } from "./identities/ssh-server";
import type { Service } from "./sync";

/** Somebody who has an account there, whoever made it. */
export type SeenAccount = Pick<z.input<typeof FoundAccount>, "name" | "about" | "strong" | "enabled" | "service"> & {
  /** What the other side calls it for ever, also under another name. */
  id: string;
  changedAt: Date | null;
  usedAt: Date | null;
};
/** `svc-backup`, `sql_service`: people call those of programs so everywhere. */
const ofProgram = (name: string) => /^(svc|srv|service|app|sa)[-_.]|[-_.](svc|srv|service)$/i.test(name);
const dated = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date;
};
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const yes = (value: unknown) => ["1", "Y", "true", "t"].includes(text(value));

// Directories -----------------------------------------------------------------
const list = (value: Entry[string] | undefined) =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);
/** `CN=Lina,OU=People,DC=corp` stands in `OU=People,DC=corp`. A comma may be part of a name. */
const parentOf = (dn: string) => dn.replace(/^(?:\\.|[^,\\])*,/, "");
/** Hundreds of nanoseconds since the year 1601. 0 and the largest number mean never. */
const fromFileTime = (value: unknown) => {
  const ticks = BigInt(/^\d+$/.test(text(value)) ? text(value) : 0);
  return ticks <= 0n || ticks >= 9_000_000_000_000_000_000n
    ? null
    : new Date(Number(ticks / 10_000n - 11_644_473_600_000n));
};
/** 20261223101500Z */
const fromGeneralized = (value: unknown) => {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(text(value));
  return parts ? new Date(`${parts[1]}-${parts[2]}-${parts[3]}T${parts[4]}:${parts[5]}:${parts[6]}Z`) : null;
};
const fromDays = (value: unknown) => (Number(value) > 0 ? new Date(Number(value) * 86_400_000) : null);
/** S-1-5-21-…-512, out of its bytes. */
const sidOf = (raw: Entry[string] | undefined) => {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.alloc(0);
  if (bytes.length < 8) return "";
  const parts = Array.from({ length: bytes[1]! }, (_, i) => bytes.readUInt32LE(8 + i * 4));
  return ["S", bytes[0], bytes.readUIntBE(2, 6), ...parts].join("-");
};
/** Administrators, those of accounts, of servers, of printing and of backups; and of the domain, the schema and the forest. */
const mighty = /^S-1-5-32-(544|548|549|550|551)$|^S-1-5-21-[\d-]+-(512|518|519)$/;
const [noPasswordEnd, isDisabled] = [0x10000, 0x2];

async function inWindowsDirectory(client: Client, base: string): Promise<SeenAccount[]> {
  const all = async (filter: string, attributes: string[], raw: string[]) =>
    (
      await client.search(base, {
        ...{ scope: "sub", filter, attributes, explicitBufferAttributes: raw, paged: { pageSize: 500 } },
      })
    ).searchEntries;
  const groups = await all("(objectClass=group)", ["objectSid", "memberOf"], ["objectSid"]);
  const above = new Map(groups.map((one) => [one.dn.toLowerCase(), list(one.memberOf)]));
  const strong = new Set(groups.filter((one) => mighty.test(sidOf(one.objectSid))).map(({ dn }) => dn.toLowerCase()));
  const bySid = new Map(groups.map((one) => [sidOf(one.objectSid), one.dn]));
  /** Groups are in groups, and some of them in a circle. */
  const reaches = (from: string[]) => {
    const [left, seen] = [[...from], new Set<string>()];
    for (let one = left.pop()?.toLowerCase(); one !== undefined; one = left.pop()?.toLowerCase()) {
      if (strong.has(one)) return true;
      if (seen.has(one)) continue;
      seen.add(one);
      left.push(...(above.get(one) ?? []));
    }
    return false;
  };
  const people = await all(
    // Computers are users, too, and nobody signs in as one.
    "(&(objectClass=user)(!(objectClass=computer)))",
    [
      ...["sAMAccountName", "objectGUID", "objectSid", "memberOf", "primaryGroupID", "userAccountControl"],
      ...["pwdLastSet", "lastLogonTimestamp", "accountExpires", "servicePrincipalName"],
    ],
    ["objectGUID", "objectSid"],
  );
  const managed = await all(
    "(|(objectClass=msDS-GroupManagedServiceAccount)(objectClass=msDS-ManagedServiceAccount))",
    ["sAMAccountName", "objectGUID", "memberOf", "userAccountControl", "pwdLastSet", "lastLogonTimestamp"],
    ["objectGUID"],
  );
  const seen = (one: Entry, service: boolean): SeenAccount => {
    const name = text(one.sAMAccountName);
    const flags = Number(one.userAccountControl);
    const until = fromFileTime(one.accountExpires);
    // The first group of a user is in no list. It is known by the end of its number.
    const first = bySid.get(sidOf(one.objectSid).replace(/\d+$/, text(one.primaryGroupID)));
    return {
      id: (one.objectGUID as Buffer).toString("hex"),
      ...{ name, about: parentOf(one.dn) },
      strong: reaches([...list(one.memberOf), ...(first ? [first] : [])]),
      enabled: !(flags & isDisabled) && !(until && until.getTime() < Date.now()),
      service: service || !!list(one.servicePrincipalName).length || !!(flags & noPasswordEnd) || ofProgram(name),
      changedAt: fromFileTime(one.pwdLastSet),
      usedAt: fromFileTime(one.lastLogonTimestamp),
    };
  };
  return [...people.map((one) => seen(one, false)), ...managed.map((one) => seen(one, true))];
}
async function inDirectory(service: ReturnType<typeof ldapConnection>): Promise<SeenAccount[]> {
  return service.as(async (client) => {
    const { searchEntries } = await client.search("", {
      ...{ scope: "base", attributes: ["defaultNamingContext", "namingContexts"] },
    });
    const [root] = searchEntries;
    const windows = text(root?.defaultNamingContext);
    if (windows) return inWindowsDirectory(client, windows);
    const found: SeenAccount[] = [];
    for (const base of list(root?.namingContexts)) {
      const all = async (filter: string, attributes: string[]) =>
        (await client.search(base, { scope: "sub", filter, attributes, paged: { pageSize: 500 } })).searchEntries;
      const groups = await all(
        "(|(objectClass=groupOfMembers)(objectClass=groupOfNames)(objectClass=groupOfUniqueNames)(objectClass=posixGroup))",
        [...["cn", "member", "uniqueMember", "memberUid"]],
      );
      const strong = new Set(
        groups
          .filter(({ cn }) =>
            list(cn).some((name) => /^((domain|ldap)[ -])?admin(istrator)?s?$|^(wheel|sudo|root)$/i.test(name)),
          )
          .flatMap(({ member, uniqueMember, memberUid }) => [member, uniqueMember, memberUid].flatMap(list))
          .map((one) => one.toLowerCase()),
      );
      // Whoever may not see passwords finds nobody by them. The kinds of entries say enough then.
      const kinds = ["posixAccount", "inetOrgPerson", "simpleSecurityObject", "account"];
      const people = await all(`(|(userPassword=*)${kinds.map((kind) => `(objectClass=${kind})`).join("")})`, [
        ...["uid", "cn", "entryUUID", "pwdAccountLockedTime", "pwdChangedTime", "shadowLastChange", "shadowExpire"],
        ...["authTimestamp", "pwdLastSuccess"],
      ]);
      for (const one of people) {
        const name = list(one.uid)[0] ?? list(one.cn)[0] ?? one.dn;
        const until = fromDays(list(one.shadowExpire)[0]);
        found.push({
          id: list(one.entryUUID)[0] ?? one.dn.toLowerCase(),
          ...{ name, about: parentOf(one.dn) },
          strong: strong.has(one.dn.toLowerCase()) || strong.has(name.toLowerCase()),
          enabled: !list(one.pwdAccountLockedTime).length && !(until && until.getTime() < Date.now()),
          service: ofProgram(name),
          changedAt: fromGeneralized(list(one.pwdChangedTime)[0]) ?? fromDays(list(one.shadowLastChange)[0]),
          usedAt: fromGeneralized(list(one.pwdLastSuccess)[0] ?? list(one.authTimestamp)[0]),
        });
      }
    }
    return found;
  });
}

// Databases -------------------------------------------------------------------
const rows = (ask: string, read: (row: Row) => SeenAccount) => async (service: SqlService) =>
  (await service.as({}, (sql) => sql.run(ask))).map(read);

const inPostgres = rows(
  `select r.oid::text as id, rolname as name, rolsuper or rolcreaterole or rolbypassrls or rolreplication as strong,
      coalesce(rolvaliduntil > now(), true) as enabled,
      (select string_agg(g.rolname, ', ' order by g.rolname) from pg_auth_members m join pg_roles g on g.oid = m.roleid
        where m.member = r.oid) as about,
      (select max(backend_start) from pg_stat_activity a where a.usesysid = r.oid) as used
    from pg_roles r where rolcanlogin order by rolname`,
  ({ id, name, strong, enabled, about, used }) => ({
    ...{ id: text(id), name: text(name), about: text(about), strong: yes(strong), enabled: yes(enabled) },
    ...{ service: ofProgram(text(name)), changedAt: null, usedAt: dated(used) },
  }),
);
/** The columns are different in each version, and in MariaDB, so all of them are taken. */
const inMysql = async (service: SqlService): Promise<SeenAccount[]> => {
  const all = await service.as({}, (sql) => sql.run("select * from mysql.user"));
  return all
    .filter(({ User, is_role }) => User && !yes(is_role))
    .map((row) => {
      const [name, host] = [text(row.User), text(row.Host)];
      return {
        ...{ id: `${name}@${host}`, name, about: host === "%" ? "" : host },
        strong: ["Super_priv", "Create_user_priv", "Grant_priv", "File_priv"].some((right) => yes(row[right])),
        ...{ enabled: !yes(row.account_locked), service: ofProgram(name) },
        ...{ changedAt: dated(row.password_last_changed), usedAt: null },
      };
    });
};
const inMssql = rows(
  `select convert(varchar(200), p.sid, 1) as id, p.name, p.type_desc as about, p.is_disabled as closed,
      case when is_srvrolemember('sysadmin', p.name) = 1 or is_srvrolemember('securityadmin', p.name) = 1 then 1 else 0 end as strong,
      cast(loginproperty(p.name, 'PasswordLastSetTime') as datetime) as changed,
      (select max(login_time) from sys.dm_exec_sessions s where s.security_id = p.sid) as used
    from sys.server_principals p where p.type in ('S', 'U', 'E') and p.name not like '##%' and p.name not like 'NT %'`,
  (row) => ({
    ...{
      id: text(row.id),
      name: text(row.name),
      about: "",
      strong: yes(row.strong),
      enabled: !yes(Number(row.closed)),
    },
    ...{ service: ofProgram(text(row.name)), changedAt: dated(row.changed), usedAt: dated(row.used) },
  }),
);
const inOracle = rows(
  `select to_char(user_id) as id, username as name, default_tablespace as about, account_status as status,
      cast(password_change_date as date) as changed, cast(last_login as date) as used, oracle_maintained as own,
      (select count(*) from dba_role_privs where grantee = username and granted_role in ('DBA', 'SYSDBA', 'IMP_FULL_DATABASE')) as strong
    from dba_users`,
  (row) => ({
    ...{ id: text(row.ID), name: text(row.NAME), about: text(row.ABOUT) },
    strong: Number(row.STRONG) > 0 || ["SYS", "SYSTEM"].includes(text(row.NAME)),
    ...{
      enabled: !/LOCKED|EXPIRED(?!\(GRACE)/.test(text(row.STATUS)),
      service: yes(row.OWN) || ofProgram(text(row.NAME)),
    },
    ...{ changedAt: dated(row.CHANGED), usedAt: dated(row.USED) },
  }),
);
const mightyRoles =
  /^(root|__system|userAdminAnyDatabase|dbAdminAnyDatabase|readWriteAnyDatabase|clusterAdmin|restore)$/;
type MongoUser = { _id: string; user: string; db: string; roles: { role: string; db: string }[] };
const inMongo = async (service: ReturnType<typeof mongoConnection>): Promise<SeenAccount[]> => {
  const { users } = await service.as({}, (run) => run("admin", { usersInfo: { forAllDBs: true } }));
  return (users as MongoUser[]).map(({ _id, user, db, roles }) => ({
    ...{ id: text(_id), name: user, about: db },
    strong: roles.some(
      ({ role, db }) => mightyRoles.test(role) || (db === "admin" && /^(dbOwner|userAdmin)$/.test(role)),
    ),
    ...{ enabled: true, service: ofProgram(user), changedAt: null, usedAt: null },
  }));
};

// Servers ---------------------------------------------------------------------
/** What is not readable for this user is asked again as root, where `sudo` lets that happen without a password. */
const asRoot = (command: string) => `{ ${command} 2>/dev/null || sudo -n ${command} 2>/dev/null; }`;
const inUnix = async (service: Server): Promise<SeenAccount[]> => {
  const script = [
    "export LC_ALL=C",
    "echo @passwd; getent passwd 2>/dev/null || cat /etc/passwd",
    "echo @group; getent group 2>/dev/null || cat /etc/group",
    `echo @shadow; ${asRoot("cat /etc/shadow")}`,
    `echo @seen; lastlog2 2>/dev/null || ${asRoot("lastlog")}`,
    "true",
  ].join("\n");
  const said = await service.as((run) => run(script));
  const part = (name: string) =>
    (said.split(/^@(?=\w+$)/m).find((one) => one.startsWith(`${name}\n`)) ?? "").split("\n").slice(1).filter(Boolean);
  const cells = (line: string) => line.split(":");
  const shadow = new Map(part("shadow").map((line) => [cells(line)[0]!, cells(line)]));
  const groups = part("group").map(cells);
  const strong = new Set(
    groups
      .filter(([name]) => /^(root|sudo|wheel|admin|docker)$/.test(name!))
      .flatMap((one) => one[3]?.split(",") ?? []),
  );
  const strongIds = new Set(
    groups.filter(([name]) => /^(root|sudo|wheel|admin|docker)$/.test(name!)).map((one) => one[2]),
  );
  const seen = new Map(
    part("seen").flatMap((line) => {
      const [, name, when] =
        /^(\S+)\s.*?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \w{3}\s+\d+ [\d:]+ (?:[+-]\d{4} )?\d{4})/.exec(line) ?? [];
      return name ? [[name, dated(when!.replace(/ ([+-]\d{4}) (\d{4})$/, " $2 $1"))] as const] : [];
    }),
  );
  return part("passwd").flatMap((line) => {
    const [name = "", , uid = "", gid = "", about = "", , shell = ""] = cells(line);
    const closed = /(nologin|false|sync|shutdown|halt)$/.test(shell);
    const system = Number(uid) < 1000 && uid !== "0";
    // Every system brings two dozen that nobody can sign in with.
    if (closed && (system || uid === "65534")) return [];
    const [, hash = "", changed, , , , , until] = shadow.get(name) ?? [];
    const expired = fromDays(until);
    return [
      {
        ...{ id: uid === "0" ? name : `${uid}/${name}`, name, about: about.split(",")[0]! },
        strong: uid === "0" || strong.has(name) || strongIds.has(gid),
        // An `!` in front of a password locks it. A lone one means that there never was any, and a key may still open it.
        enabled: !closed && !/^!+[^!*]/.test(hash) && !(expired && expired.getTime() < Date.now()),
        ...{ service: system || ofProgram(name), changedAt: fromDays(changed), usedAt: seen.get(name) ?? null },
      },
    ];
  });
};

const finders: { [K in AccountSearchKind]: (service: any) => Promise<SeenAccount[]> } = {
  ldap: inDirectory,
  postgresql: inPostgres,
  mysql: inMysql,
  mssql: inMssql,
  oracle: inOracle,
  mongodb: inMongo,
  ssh: inUnix,
};
/** Everybody who has an account at this service. */
export function findAccounts(kind: string, service: Service): Promise<SeenAccount[]> {
  const find = finders[kind as AccountSearchKind];
  if (!find) throw new ProviderError("Hirz", 400, "unsupported", "Nobody can look for accounts there.");
  return find(service);
}
/** The server that a connection leads to, to know which accounts here are the ones over there. */
export const hostOf = (kind: string, settings: Record<string, unknown>): string => {
  const { url, host, hosts } = settings as { url?: string; host?: string; hosts?: string[] };
  if (kind === "ldap") return "";
  return (host ?? hosts?.[0]?.replace(/:\d+$/, "") ?? (url ? new URL(url).hostname : "")).toLowerCase();
};

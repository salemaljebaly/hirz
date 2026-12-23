import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { type Postgres, postgresConnection, postgresIssuer } from "../databases/postgresql";
import type { Reach } from "../databases/sql";
import { bearer, type Fetch, orNone, ProviderError, part, rest } from "../http";
import { type Choice, named } from "../sync";

type Branch = { id: string; name: string; default: boolean };
export function neonConnection({ apiKey }: ConnectionSettings<"neon">, send: Fetch, reach: Reach) {
  const api = rest("Neon", "https://console.neon.tech/api/v2", bearer(apiKey), send);
  const branches = async (project: string): Promise<Branch[]> =>
    (await api("GET", `/projects/${part(project)}/branches?limit=1000`)).branches;
  return {
    api,
    branches,
    /** The database itself, as the role that owns it. */
    async database(project: string, branch: string, name: string): Promise<Postgres> {
      const at = `/projects/${part(project)}`;
      const { database } = await api("GET", `${at}/branches/${part(branch)}/databases/${part(name)}`);
      const query = new URLSearchParams({ branch_id: branch, database_name: name, role_name: database.owner_name });
      const { uri } = await api("GET", `${at}/connection_uri?${query}`);
      const url = new URL(uri);
      const settings = {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: name,
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        tls: "verify" as const,
      };
      return postgresConnection(settings, send, reach);
    },
    check: async () => {
      // A key of an organisation belongs to no person.
      const me = await orNone(api("GET", "/users/me")).catch(() => undefined);
      if (!me) await api("GET", "/projects?limit=1");
      return (me?.login ?? me?.email ?? "Neon") as string;
    },
  };
}
type Neon = ReturnType<typeof neonConnection>;

/** A database that was asleep, or was copied a moment ago, needs some seconds. */
async function awake<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++)
    try {
      return await work();
    } catch (error) {
      if (i === 20 || !(error instanceof ProviderError && (error.mayPass || error.status === 423))) throw error;
      await Bun.sleep(1000);
    }
}
export const neonDynamic = issuing<Neon, "neon">("neon", {
  issuer(service, settings) {
    const { project, database, copy } = settings;
    const at = `/projects/${part(project)}/branches`;
    const parent = async () => {
      const all = await service.branches(project);
      const found = all.find(({ id, name, default: usual }) =>
        settings.branch ? [id, name].includes(settings.branch) : usual,
      );
      if (!found) throw new ProviderError("Neon", 404, "no_branch", "Neon has no such branch.");
      return found.id;
    };
    const place = { ...settings, database };
    const on = async (branch: string) => postgresIssuer(await service.database(project, branch, database), place);
    return {
      async issue(grant) {
        let branch = await parent();
        if (copy) {
          const body = { branch: { name: grant.name, parent_id: branch }, endpoints: [{ type: "read_write" }] };
          branch = (await awake(() => service.api("POST", at, body))).branch.id;
        }
        return awake(async () => {
          const makes = await on(branch);
          // The try before this one may have come half way.
          await makes.remove(grant);
          return makes.issue(grant);
        });
      },
      ...(!copy && {
        renew: async (held: { name: string }, until: Date) =>
          awake(async () => (await on(await parent())).renew?.(held, until)),
      }),
      async remove(held) {
        if (!copy) return awake(async () => (await on(await parent())).remove(held));
        const mine = (await service.branches(project)).filter(({ name }) => name === held.name);
        for (const { id } of mine) await awake(() => orNone(service.api("DELETE", `${at}/${part(id)}`)));
      },
    };
  },
  choices: {
    project: async ({ api }) => {
      const { projects } = await api("GET", "/projects?limit=400");
      return projects.map(({ id, name }: { id: string; name: string }): Choice => ({ value: id, label: name }));
    },
    branch: async ({ branches }, { project = "" }) => named((await branches(project)).map(({ name }) => name)),
    database: async ({ api, branches }, { project = "", branch }) => {
      const all = await branches(project);
      const { id } = all.find(({ name, default: usual }) => (branch ? name === branch : usual)) ?? all[0]!;
      const { databases } = await api("GET", `/projects/${part(project)}/branches/${part(id)}/databases`);
      return named(databases.map(({ name }: { name: string }) => name));
    },
  },
});

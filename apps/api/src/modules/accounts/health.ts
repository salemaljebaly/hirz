import { type AccountKind, accountKinds } from "@hirz/contracts";
import { logins } from "@hirz/db";
import { aws, azureFromApp, gcpFromKey, slashless, trusting } from "@hirz/providers";
import { hasConsole, openConsole } from "@hirz/providers/consoles";
import { eq, lte, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { wayOf } from "../../core/way";
import { patient, reasonOf } from "../connections";
import { heldFor } from "../dynamic/held";
import { adminsOf, inform } from "../notices";
import { atServer, type Road } from "./doors";
import { loginOf } from "./live";
import { fill, type Login, lookIn, type Opened } from "./open";
import { isScreen, tryWindows } from "./screens";

/** Signs in and leaves again. It throws with the reason when the credential does not open the door. */
export async function tryOut({ kind, settings, ...rest }: Opened, road: Road): Promise<void> {
  const opened = { kind, settings, ...rest };
  if (kind === "ssh") return (await atServer(opened, road)).close();
  if (hasConsole(kind)) return void (await openConsole(kind, settings, loginOf(opened), road)).close();
  if (isScreen(opened)) return tryWindows(opened, road);
  const { send } = road;
  if (kind === "kubernetes") {
    const { url, token, ca } = settings as Opened<"kubernetes">["settings"];
    const response = await trusting(send, ca)(`${slashless(url)}/apis/authentication.k8s.io/v1/selfsubjectreviews`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ apiVersion: "authentication.k8s.io/v1", kind: "SelfSubjectReview" }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Kubernetes refused the token (${response.status}).`);
    return;
  }
  const own = settings as Record<string, string>;
  if (kind === "aws-iam") {
    const keys = { accessKeyId: own.keyId!, secretAccessKey: own.secretKey!, until: Number.POSITIVE_INFINITY };
    const { sessionToken } = own;
    const sts = aws({
      keys: async () => ({ ...keys, ...(sessionToken && { sessionToken }) }),
      ...{ region: own.region!, service: "sts", send },
    });
    await sts.form("GetCallerIdentity", "2011-06-15", {});
  }
  if (kind === "azure-cli") {
    const app = { tenantId: own.tenant!, clientId: own.clientId!, clientSecret: own.clientSecret! };
    await azureFromApp(app, "https://management.azure.com", send)();
  }
  if (kind === "gcp-service-account") await gcpFromKey(JSON.parse(own.key!), send)();
}

/** Signs in with what the settings of an account point at. A credential that is made for this ends right after. */
export async function tryLogin(ctx: Context, login: Login) {
  const { services } = ctx;
  await patient(ctx.tx);
  let sealed: Buffer | null = null;
  const held = await heldFor(ctx, {
    ...{ place: { "account-check": login.id }, until: new Date(Date.now() + 60_000), read: async () => sealed },
    keep: async (next) => {
      sealed = next;
    },
  });
  try {
    const road = await wayOf(services, login);
    await tryOut(await fill(login.kind as AccountKind, login.settings, lookIn(ctx, login, held)), road);
    return { works: true, problem: null, checkedAt: new Date(), nextCheckAt: sql`now() + interval '1 day'` };
  } catch (error) {
    // What a database says about a sign-in names the user and never the password.
    const problem = error instanceof Refusal || !(error instanceof Error) ? reasonOf(error) : error.message;
    const next = sql`now() + interval '1 hour'`;
    return { works: false, problem: problem.slice(0, 500), checkedAt: new Date(), nextCheckAt: next };
  } finally {
    await held.end();
  }
}

/** Once a day: whether each credential still opens its door, before somebody needs it at night. */
export async function checkLogins(services: Services) {
  const rows = await services.system
    .update(logins)
    // Whoever takes it has ten minutes. Then another one tries.
    .set({ nextCheckAt: sql`now() + interval '10 minutes'` })
    .where(lte(logins.nextCheckAt, sql`now()`))
    .returning();
  for (const row of rows)
    await asSystem(services, row, { id: row.id, name: `Account: ${row.name}` }, async (ctx) => {
      const next = await tryLogin(ctx, row);
      await ctx.tx.update(logins).set(next).where(eq(logins.id, row.id));
      if (row.works === null || row.works === next.works) return;
      const { rows: places } = await ctx.tx.execute<{ slug: string }>(
        sql`select slug from environments where id = ${row.environmentId}`,
      );
      const about = { id: row.id, name: row.name, kind: row.kind, environment: places[0]!.slug, path: row.path };
      if (next.works) return ctx.emit("account.recovered", about);
      ctx.emit("account.failed", { ...about, problem: next.problem ?? "" });
      const { name: project, slug } = ctx.project.row;
      await inform({ tx: ctx.tx, jobs: services.jobs }, row, await adminsOf(ctx.tx, row.projectId), {
        ...{ kind: "account-failed", about: `${row.id}/${next.checkedAt.toISOString().slice(0, 10)}` },
        data: { name: row.name, project, title: accountKinds[row.kind as AccountKind].title },
        page: `/projects/${slug}/accounts`,
      });
    });
}

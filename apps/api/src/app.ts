import { sha256 } from "@hirz/crypto";
import { sql } from "drizzle-orm";
import type { Services } from "./core/context";
import { Refusal } from "./core/errors";
import { jobsSchema } from "./core/jobs";
import { mcp } from "./core/mcp";
import { Api } from "./core/server";
import { accountsModule } from "./modules/accounts";
import { agentAsksModule, agentBundlesModule, agentSessionsModule, brokerModule } from "./modules/agent-work";
import { agentsModule } from "./modules/agents";
import { approvalsModule } from "./modules/approvals";
import { auditModule } from "./modules/audit";
import { billingModule } from "./modules/billing";
import { certificatesModule } from "./modules/certificates";
import { connectionsModule } from "./modules/connections";
import { decoysModule } from "./modules/decoys";
import { devicesModule } from "./modules/devices";
import { directoriesModule } from "./modules/directories";
import { dynamicModule } from "./modules/dynamic";
import { eventsModule } from "./modules/events";
import { gatewaysModule } from "./modules/gateways";
import { groupsModule } from "./modules/groups";
import { insightsModule } from "./modules/insights";
import { keysModule } from "./modules/keys";
import { kmipModule } from "./modules/kmip";
import { machinesModule } from "./modules/machines";
import { migrationsModule } from "./modules/migrations";
import { mobileModule } from "./modules/mobile";
import { noticesModule } from "./modules/notices";
import { oauthAppsModule } from "./modules/oauth-apps";
import { organizationsModule } from "./modules/organizations";
import { projectsModule } from "./modules/projects";
import { rotationsModule } from "./modules/rotations";
import { scanningModule } from "./modules/scanning";
import { secretsModule } from "./modules/secrets";
import { serverModule } from "./modules/server";
import { sharesModule } from "./modules/shares";
import { signInModule } from "./modules/sign-in";
import { syncsModule } from "./modules/syncs";
import { templatesModule } from "./modules/templates";
import { tokensModule } from "./modules/tokens";

/** What waits, what is late, and what gave up. */
async function gauges({ system, app }: Services) {
  const { rows } = await system.execute<{ name: string; state: string; count: number }>(
    sql`select name, state::text, count(*)::int from ${sql.identifier(jobsSchema)}.job
        where state in ('created', 'retry', 'active', 'failed') group by 1, 2 order by 1, 2`,
  );
  return [
    ...rows.map(({ name, state, count }) => ({
      name: "hirz_jobs",
      labels: `job="${name}",state="${state}"`,
      value: count,
    })),
    { name: "hirz_database_waiting", labels: "", value: app.$client.waitingCount + system.$client.waitingCount },
  ];
}

export function createApi(services: Services): Api {
  const api = new Api(services);
  api.http.get("/health", (c) => c.json({ ok: true }));
  api.http.get("/ready", async (c) => {
    await services.system.execute(sql`select 1`);
    return c.json({ ok: true });
  });
  api.http.get("/metrics", async (c) => {
    const token = services.settings.HIRZ_METRICS_TOKEN;
    if (!token) return c.notFound();
    if (sha256(c.req.header("authorization") ?? "") !== sha256(`Bearer ${token}`))
      throw new Refusal("not_signed_in", "Send the token of HIRZ_METRICS_TOKEN.");
    return c.text(services.telemetry.metrics(await gauges(services)));
  });
  api.http.get("/openapi.json", (c) => c.json(api.openApi()));
  organizationsModule(api);
  groupsModule(api);
  templatesModule(api);
  tokensModule(api);
  auditModule(api);
  machinesModule(api);
  signInModule(api);
  directoriesModule(api);
  oauthAppsModule(api);
  devicesModule(api);
  agentsModule(api);
  agentBundlesModule(api);
  agentSessionsModule(api);
  agentAsksModule(api);
  brokerModule(api);
  mcp(api);
  projectsModule(api);
  secretsModule(api);
  approvalsModule(api);
  sharesModule(api);
  insightsModule(api);
  connectionsModule(api);
  gatewaysModule(api);
  syncsModule(api);
  dynamicModule(api);
  rotationsModule(api);
  decoysModule(api);
  scanningModule(api);
  keysModule(api);
  certificatesModule(api);
  kmipModule(api);
  migrationsModule(api);
  mobileModule(api);
  accountsModule(api);
  eventsModule(api);
  noticesModule(api);
  serverModule(api);
  billingModule(api);
  return api;
}

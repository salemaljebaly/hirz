import { sql } from "drizzle-orm";
import type { Services } from "./core/context";
import { mcp } from "./core/mcp";
import { Api } from "./core/server";
import { agentsModule } from "./modules/agents";
import { devicesModule } from "./modules/devices";
import { organizationsModule } from "./modules/organizations";
import { projectsModule } from "./modules/projects";
import { secretsModule } from "./modules/secrets";
import { sharesModule } from "./modules/shares";
import { tokensModule } from "./modules/tokens";

export function createApi(services: Services): Api {
  const api = new Api(services);
  api.http.get("/health", (c) => c.json({ ok: true }));
  api.http.get("/ready", async (c) => {
    await services.system.execute(sql`select 1`);
    return c.json({ ok: true });
  });
  api.http.get("/openapi.json", (c) => c.json(api.openApi()));
  organizationsModule(api);
  tokensModule(api);
  devicesModule(api);
  agentsModule(api);
  mcp(api);
  projectsModule(api);
  secretsModule(api);
  sharesModule(api);
  return api;
}

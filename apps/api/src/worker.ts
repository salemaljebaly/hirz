import { readSettings } from "@hirz/config";
import { sql } from "drizzle-orm";
import { work } from "./jobs";
import { migrate, start } from "./services";

const settings = readSettings();
await migrate(settings);
const services = await start(settings, { worker: true });
await services.keys.moveToCurrentRoot(services.system);
await work(services);
const door = Bun.serve({
  port: settings.HIRZ_WORKER_PORT,
  hostname: "0.0.0.0",
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname !== "/health" && pathname !== "/ready") return new Response(null, { status: 404 });
    if (pathname === "/ready") await services.system.execute(sql`select 1`);
    return Response.json({ ok: true });
  },
  error: () => Response.json({ ok: false }, { status: 503 }),
});
services.log.info("The worker is ready", { port: door.port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    // Running jobs get twenty seconds; what does not finish runs again elsewhere.
    await services.stop();
    process.exit(0);
  });
}

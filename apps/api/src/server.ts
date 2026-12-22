import { readSettings } from "@hirz/config";
import { createApi } from "./app";
import { migrate, start } from "./services";

const settings = readSettings();
await migrate(settings);
const services = await start(settings);
const { http } = createApi(services);
const server = Bun.serve({
  port: settings.HIRZ_PORT,
  hostname: "0.0.0.0",
  idleTimeout: 60,
  fetch: (request, self) => http.fetch(request, self),
});
services.log.info("The API is ready", { port: server.port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await server.stop();
    await services.stop();
    process.exit(0);
  });
}

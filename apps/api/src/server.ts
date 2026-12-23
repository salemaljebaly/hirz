import { readSettings } from "@hirz/config";
import { createApi } from "./app";
import { listen } from "./listen";
import { serveKmip } from "./modules/kmip/server";
import { migrate, start } from "./services";

const settings = readSettings();
await migrate(settings);
const services = await start(settings);
const { http } = createApi(services);
const server = listen(services, http, settings.HIRZ_PORT);
const kmip = settings.HIRZ_KMIP_PORT ? await serveKmip(services, settings.HIRZ_KMIP_PORT) : undefined;
services.log.info("The API is ready", { port: server.port, ...(kmip && { kmip: kmip.port }) });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await Promise.all([server.stop(), kmip?.stop()]);
    await services.stop();
    process.exit(0);
  });
}

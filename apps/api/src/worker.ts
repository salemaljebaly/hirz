import { readSettings } from "@hirz/config";
import { work } from "./jobs";
import { migrate, start } from "./services";

const settings = readSettings();
await migrate(settings);
const services = await start(settings, { worker: true });
await services.keys.moveToCurrentRoot(services.system);
await work(services);
services.log.info("The worker is ready");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    // Running jobs get twenty seconds; what does not finish runs again elsewhere.
    await services.stop();
    process.exit(0);
  });
}

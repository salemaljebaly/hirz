import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { commandLine } from "../../tools/release";
import { scratch } from "./scratch";

const root = join(import.meta.dir, "../..");
/** A place that has the command line to download, as the page of a release does. */
export async function downloads() {
  const folder = scratch("hirz-downloads");
  const file = "hirz-linux-x64";
  await commandLine("linux-x64", join(folder, file), { here: true });
  writeFileSync(join(folder, "SHA256SUMS"), await $`sha256sum ${file}`.cwd(folder).text());
  copyFileSync(join(root, "apps/web/public/install.sh"), join(folder, "install.sh"));
  const server = Bun.serve({
    port: 0,
    fetch: ({ url }) => new Response(Bun.file(join(folder, new URL(url).pathname))),
  });
  return {
    folder,
    /** What to write in place of the address in a guide, seen from this host or from a container. */
    replace: (host = "localhost") => {
      const from = `http://${host}:${server.port}`;
      return { "https://hirz.example.com/install.sh | ": `${from}/install.sh | HIRZ_DOWNLOADS=${from} ` };
    },
    stop: () => server.stop(true),
  };
}

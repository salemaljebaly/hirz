import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { scratch } from "./scratch";

const root = join(import.meta.dir, "../..");
/** A place that has the command line to download, as the page of a release does. */
export async function downloads() {
  const folder = scratch("hirz-downloads");
  const flags = ["--minify", "--external", "cpu-features", "--external", "*.node"];
  const file = "hirz-linux-x64";
  await $`bun build --compile ${flags} --outfile ${folder}/${file} apps/cli/src/main.ts`.cwd(root).quiet();
  writeFileSync(join(folder, "SHA256SUMS"), await $`sha256sum ${file}`.cwd(folder).text());
  copyFileSync(join(root, "apps/web/public/install.sh"), join(folder, "install.sh"));
  const server = Bun.serve({
    port: 0,
    fetch: ({ url }) => new Response(Bun.file(join(folder, new URL(url).pathname))),
  });
  return {
    /** What to write in place of the address in a guide, seen from this host or from a container. */
    replace: (host = "localhost") => {
      const from = `http://${host}:${server.port}`;
      return { "https://hirz.example.com/install.sh | ": `${from}/install.sh | HIRZ_DOWNLOADS=${from} ` };
    },
    stop: () => server.stop(true),
  };
}

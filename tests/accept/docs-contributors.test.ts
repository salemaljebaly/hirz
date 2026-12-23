import { expect, test } from "bun:test";
import { join } from "node:path";
import { $ } from "bun";
import { runGuide } from "../support/guide";
import { scratch } from "../support/scratch";

test("somebody who wants to work on this gets from a fresh copy to passing checks", async () => {
  const root = join(import.meta.dir, "../..");
  const folder = scratch("hirz-contributor");
  await $`git ls-files -co --exclude-standard -z | tar --null -cf - -T - | tar -xf - -C ${folder}`.cwd(root).quiet();
  await $`git init -q && git add -A`.cwd(folder).quiet();
  const port = String(20_000 + Math.floor(Math.random() * 20_000));
  const name = `hirz-contributor-${port}`;
  try {
    const steps = await runGuide("README.md", {
      part: "Work on it",
      folder,
      replace: { "--name hirz-pg -p 54329": `--name ${name} -p ${port}` },
      env: {
        ...(process.env as Record<string, string>),
        TEST_DATABASE_URL: `postgres://postgres:postgres@localhost:${port}/postgres`,
      },
    });
    expect(steps[0]!.said).toContain("0 fail");
  } finally {
    await $`docker rm -fv ${name}`.quiet().nothrow();
  }
}, 600_000);

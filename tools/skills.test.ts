import { expect, test } from "bun:test";
import { problemsOf } from "./skills";

test("a command or a path that is gone is reported", () => {
  const run = (text: string) => problemsOf("a.md", text, ["verify"], (path) => path === "apps/api/src/app.ts");
  expect(run("Run `bun run verify` and read `apps/api/src/app.ts`, then `apps/api/src/modules/<name>.ts`.")).toEqual(
    [],
  );
  expect(run("Run `bun run nothing`.\n```bash\nbun run gone\n```\nSee `apps/api/src/gone.ts`.")).toHaveLength(3);
});

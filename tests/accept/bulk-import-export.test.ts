import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { signedIn } from "../support/cli";
import { owner, testServer } from "../support/server";

test("export, then import into an empty environment, gives the same names and values in every format", async () => {
  const server = await testServer();
  const cli = await signedIn(server, await owner(server));
  const values: Record<string, string> = {
    PEM: "-----BEGIN KEY-----\nabc\ndef==\n-----END KEY-----\n",
    ARABIC: "حِرز 🔑 مفتاح",
    QUOTES: `it's "both" \`kinds\` \\n not a line`,
    SPACES: "  two  ",
    EMPTY: "",
    COMMENT: "a # not a comment",
    REFERENCE: "https://${ARABIC}/x",
    YES: "yes",
    NUMBER: "007",
    COMMA: 'a,b;"c"\r\nd',
    TAB: "\ta\t",
  };
  for (let i = 0; i < 300; i++) values[`MANY_${i}`] = `value ${i}`;
  writeFileSync(join(cli.folder, "all.json"), JSON.stringify(values));
  const plan = await cli.json(["import", "all.json"]);
  expect(plan).toMatchObject({ applied: false, unchanged: 0 });
  expect(plan.changes).toHaveLength(Object.keys(values).length);
  expect(await cli.json(["list"])).toHaveLength(0);
  await cli.json(["import", "all.json", "--yes"]);

  for (const [format, environment] of [
    ["env", "staging"],
    ["yaml", "prod"],
    ["csv", "staging"],
    ["json", "prod"],
  ] as const) {
    const file = await cli.run(["export", "--raw", "--reveal", "--format", format]);
    writeFileSync(join(cli.folder, `copy.${format}`), file.out);
    const names = (await cli.json(["list", "-e", environment])).map((s: { name: string }) => s.name);
    if (names.length) await cli.json(["delete", ...names, "-e", environment]);
    await cli.json(["import", `copy.${format}`, "--yes", "-e", environment]);
    expect(await cli.json(["export", "--raw", "--reveal", "-e", environment])).toEqual(values);
    // A second time there is nothing left to do.
    expect((await cli.json(["import", `copy.${format}`, "-e", environment])).changes).toEqual([]);
  }
  await server.stop();
}, 60_000);

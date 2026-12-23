import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { Hirz } from "@hirz/sdk";
import { signedIn } from "../support/cli";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let cli: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server);
  cli = await signedIn(server, boss);
  await cli.json(["set", "DB_PASSWORD=old"]);
}, 60_000);
afterAll(() => server.stop());

test("a rotated secret reaches a running process within the refresh time", async () => {
  const hirz = new Hirz({ url: server.url, token: cli.token, project: "shop", environment: "dev", refreshSeconds: 1 });
  expect(await hirz.get("DB_PASSWORD")).toBe("old");
  await cli.json(["set", "DB_PASSWORD=new"]);
  await Bun.sleep(1050);
  expect(await hirz.get("DB_PASSWORD")).toBe("new");
  hirz.close();
});
test("a refused token is asked for once more", async () => {
  const asked: boolean[] = [];
  const token = (fresh: boolean) => {
    asked.push(fresh);
    return fresh ? cli.token : "hzp_ended";
  };
  const hirz = new Hirz({ url: server.url, token, project: "shop", environment: "dev" });
  expect(await hirz.get("DB_PASSWORD")).toBe("new");
  expect(asked).toEqual([false, true]);
});
test("the whole API is there, typed", async () => {
  const hirz = new Hirz({ url: server.url, token: cli.token, project: "shop", environment: "dev" });
  const { items } = await hirz.api(contract.projects.list);
  expect(items[0]!.slug).toBe("shop");
});
test("with `hirz types` the editor knows the names", async () => {
  await Bun.write(join(cli.folder, "hirz.d.ts"), (await cli.run(["types"])).out);
  const text = await Bun.file(join(cli.folder, "hirz.d.ts")).text();
  expect(text).toContain('declare module "@hirz/sdk"');
  expect(text).toContain('"DB_PASSWORD": string;');
});

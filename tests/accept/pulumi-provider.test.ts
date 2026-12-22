import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { program, terraformProvider } from "../support/programs";
import { scratch } from "../support/scratch";
import { owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let provider: string;
let binary: string;
beforeAll(async () => {
  [server, provider, binary] = await Promise.all([testServer(), terraformProvider(), program("pulumi")]);
}, 120_000);
afterAll(() => server.stop());

test("Pulumi applies, finds nothing to do the second time, and destroys, without a value it can be read from", async () => {
  const boss = await owner(server);
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Pulumi", days: 1 } });
  const folder = scratch("hirz-pulumi");
  const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
  const value = `from-pulumi-${crypto.randomUUID()}`;
  write("Pulumi.yaml", "name: shop\nruntime: nodejs\nmain: index.js\n");
  write("package.json", JSON.stringify({ name: "shop", dependencies: { "@pulumi/pulumi": "3.282.0" } }));
  write(
    "index.js",
    `const hirz = require("@pulumi/hirz");
const project = new hirz.Project("shop", { name: "Pulumi shop", slug: "pulumi-shop" });
new hirz.Secret("password", {
  project: project.slug, environment: "dev", name: "PASSWORD", valueWo: process.env.PASSWORD, valueWoVersion: 1,
});
exports.slug = project.slug;
`,
  );
  const run = async (...args: string[]) => {
    const child = Bun.spawn([join(binary, "pulumi"), ...args, "--non-interactive"], {
      cwd: folder,
      env: {
        PATH: `${binary}:${process.env.PATH}`,
        HOME: folder,
        HTTPS_PROXY: process.env.HTTPS_PROXY ?? "",
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS ?? "",
        SSL_CERT_FILE: process.env.SSL_CERT_FILE ?? "/etc/ssl/certs/ca-certificates.crt",
        PULUMI_CONFIG_PASSPHRASE: "only for this test",
        PULUMI_SKIP_UPDATE_CHECK: "true",
        HIRZ_URL: server.url,
        HIRZ_TOKEN: token,
        PASSWORD: value,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, problems, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code) throw new Error(`pulumi ${args[0]} ended with ${code}:\n${out}\n${problems}`);
    return out;
  };
  // Its own folder: `--local` would keep the state in the home of the person who runs the test.
  await run("login", `file://${folder}`);
  await run("package", "add", "terraform-provider@1.5.1", join(provider, "terraform-provider-hirz"));
  await run("stack", "init", "test");
  await run("up", "--yes", "--skip-preview");
  const query = { environment: "dev", reveal: true };
  const there = () => boss.call(contract.secrets.get, { project: "pulumi-shop", name: "PASSWORD", query });
  expect((await there()).value).toBe(value);
  expect(await run("stack", "export")).not.toContain(value);
  // Fails when there would be a change.
  await run("up", "--yes", "--skip-preview", "--expect-no-changes");
  await run("destroy", "--yes", "--skip-preview");
  expect((await refused(there())).status).toBe(404);
}, 110_000);

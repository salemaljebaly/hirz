import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { samples } from "../support/guide";
import { program, terraformProvider } from "../support/programs";
import { scratch } from "../support/scratch";
import { owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let provider: string;
let token: string;
beforeAll(async () => {
  [server, provider] = await Promise.all([testServer(), terraformProvider()]);
  boss = await owner(server);
  token = (await boss.call(contract.tokens.create, { body: { name: "Terraform", days: 1 } })).token;
}, 120_000);
afterAll(() => server.stop());

/** A folder with a configuration, and the real program that works in it. */
async function workspace(name: "terraform" | "tofu", files: Record<string, string>) {
  const folder = scratch(`hirz-${name}`);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  writeFileSync(
    join(folder, "cli.tfrc"),
    `provider_installation {\n  dev_overrides { "salemaljebaly/hirz" = "${provider}" }\n  direct {}\n}\n`,
  );
  const binary = join(await program(name), name);
  const run = async (args: string[], variables: Record<string, string> = {}, expected = [0]) => {
    const child = Bun.spawn([binary, ...args, "-no-color"], {
      cwd: folder,
      env: {
        PATH: process.env.PATH!,
        HOME: folder,
        CHECKPOINT_DISABLE: "1",
        TF_CLI_CONFIG_FILE: join(folder, "cli.tfrc"),
        TF_IN_AUTOMATION: "1",
        HIRZ_URL: server.url,
        HIRZ_TOKEN: token,
        ...variables,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, problems, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (!expected.includes(code)) throw new Error(`${name} ${args[0]} ended with ${code}:\n${out}\n${problems}`);
    return { out, problems, code };
  };
  return { folder, run, write: (file: string, text: string) => writeFileSync(join(folder, file), text) };
}
const read = async (project: string, environment: string, name: string) => {
  const query = { environment, reveal: true };
  return boss.call(contract.secrets.get, { project, name, query });
};

const head = `terraform {
  required_providers { hirz = { source = "salemaljebaly/hirz" } }
}
provider "hirz" {}
`;
describe.each(["terraform", "tofu"] as const)("%s", (name) => {
  test("Apply, apply again with no changes, and destroy; with ephemeral resources no value is in the state file", async () => {
    const slug = `infra-${name}`;
    const [first, second] = [`write-only-${crypto.randomUUID()}`, `passed-on-${crypto.randomUUID()}`];
    // Something that a person keeps by hand, and that the configuration only reads.
    const kept = await boss.call(contract.projects.create, { body: { name: `Kept ${name}` } });
    await boss.call(contract.secrets.write, {
      project: kept.slug,
      body: { environment: "dev", secrets: [{ name: "SOURCE", value: second }] },
    });
    const main = `${head}
variable "password" {
  type      = string
  ephemeral = true
}
ephemeral "hirz_secret" "source" {
  project     = "${kept.slug}"
  environment = "dev"
  name        = "SOURCE"
}
ephemeral "hirz_secrets" "all" {
  project     = "${kept.slug}"
  environment = "dev"
}
resource "hirz_project" "shop" {
  name        = "Infra ${name}"
  slug        = "${slug}"
  description = "Made by a machine"
}
resource "hirz_environment" "qa" {
  project = hirz_project.shop.slug
  name    = "QA"
}
resource "hirz_secret" "password" {
  project          = hirz_project.shop.slug
  environment      = hirz_environment.qa.slug
  name             = "PASSWORD"
  value_wo         = var.password
  value_wo_version = 1
  comment          = "From the variable"
}
resource "hirz_secret" "passed" {
  project          = hirz_project.shop.slug
  environment      = hirz_environment.qa.slug
  path             = "/api"
  name             = "PASSED"
  value_wo         = "\${ephemeral.hirz_secret.source.value}/\${ephemeral.hirz_secrets.all.values["SOURCE"]}"
  value_wo_version = 1
}
resource "hirz_secret" "plain" {
  project     = hirz_project.shop.slug
  environment = "dev"
  name        = "PLAIN"
  value       = "not hidden"
}
resource "hirz_machine" "ci" { name = "CI ${name}" }
resource "hirz_machine_sign_in" "ci" {
  machine  = hirz_machine.ci.id
  kind     = "oidc"
  settings = jsonencode({ issuer = "https://token.actions.githubusercontent.com", audiences = ["hirz"], subjects = ["repo:a/b:*"] })
}
resource "hirz_project_access" "ci" {
  project   = hirz_project.shop.slug
  kind      = "machine"
  principal = hirz_machine.ci.id
  role      = "viewer"
}
data "hirz_project" "kept" { slug = "${kept.slug}" }
output "environments" { value = data.hirz_project.kept.environments }
`;
    const { folder, run, write } = await workspace(name, { "main.tf": main });
    const variables = { TF_VAR_password: first };
    const state = () => readFileSync(join(folder, "terraform.tfstate"), "utf8");
    await run(["apply", "-auto-approve"], variables);
    expect((await read(slug, "qa", "PASSWORD")).value).toBe(first);
    const passed = await boss.call(contract.secrets.get, {
      project: slug,
      name: "PASSED",
      query: { environment: "qa", path: "/api", reveal: true },
    });
    expect(passed.value).toBe(`${second}/${second}`);
    for (const value of [first, second, token]) expect(state()).not.toContain(value);
    expect(state()).toContain("not hidden");
    expect(JSON.parse(state()).outputs.environments.value).toEqual(["dev", "staging", "prod"]);

    // 0 means that there is nothing to do, 2 that there is.
    const plan = (allowed = [0, 2]) => run(["plan", "-detailed-exitcode", "-out=plan"], variables, allowed);
    expect((await plan()).code).toBe(0);
    expect((await run(["apply", "-auto-approve"], variables)).out).toContain("0 added, 0 changed, 0 destroyed");
    for (const value of [first, second]) expect(readFileSync(join(folder, "plan"), "latin1")).not.toContain(value);

    // Somebody changes both kinds by hand. Both are found and put right.
    await boss.call(contract.secrets.write, {
      project: slug,
      body: { environment: "qa", secrets: [{ name: "PASSWORD", value: "by hand" }] },
    });
    await boss.call(contract.secrets.write, {
      project: slug,
      body: { environment: "dev", secrets: [{ name: "PLAIN", value: "by hand" }] },
    });
    expect((await plan()).out).toContain("0 to add, 2 to change, 0 to destroy");
    await run(["apply", "-auto-approve"], variables);
    expect((await read(slug, "qa", "PASSWORD")).value).toBe(first);
    expect((await read(slug, "dev", "PLAIN")).value).toBe("not hidden");
    expect((await plan()).code).toBe(0);

    // A new value goes out when its number is raised, and names change in place.
    write("main.tf", main.replace(`value_wo_version = 1`, `value_wo_version = 2`).replace('"QA"', '"Quality"'));
    variables.TF_VAR_password = `third-${crypto.randomUUID()}`;
    expect((await run(["apply", "-auto-approve"], variables)).out).toContain("0 added, 2 changed, 0 destroyed");
    expect((await read(slug, "qa", "PASSWORD")).value).toBe(variables.TF_VAR_password);
    expect(state()).not.toContain(variables.TF_VAR_password);

    await run(["destroy", "-auto-approve"], variables);
    expect((await refused(boss.call(contract.projects.get, { project: slug }))).status).toBe(404);
    const machines = await boss.call(contract.machines.list);
    expect(machines.items.map((one) => one.name)).not.toContain(`CI ${name}`);
    expect((await read(kept.slug, "dev", "SOURCE")).value).toBe(second);
  }, 60_000);

  test("what is there already is never written over, and can be taken in", async () => {
    const { slug } = await boss.call(contract.projects.create, { body: { name: `There ${name}` } });
    await boss.call(contract.secrets.write, {
      project: slug,
      body: { environment: "dev", path: "/a/b", secrets: [{ name: "OLD", value: "older" }] },
    });
    const { run, folder } = await workspace(name, {
      "main.tf": `${head}
resource "hirz_secret" "old" {
  project     = "${slug}"
  environment = "dev"
  path        = "/a/b"
  name        = "OLD"
  value       = "newer"
}
`,
    });
    const answer = await run(["apply", "-auto-approve"], {}, [1]);
    expect(answer.problems).toContain("OLD was not written");
    await run(["import", "hirz_secret.old", `${slug}/dev/a/b/OLD`]);
    expect((await run(["apply", "-auto-approve"])).out).toContain("0 added, 1 changed");
    const query = { environment: "dev", path: "/a/b", reveal: true };
    expect((await boss.call(contract.secrets.get, { project: slug, name: "OLD", query })).value).toBe("newer");
    // Both or neither of the two values is a mistake that is found before anything happens.
    rmSync(join(folder, "terraform.tfstate"));
    writeFileSync(
      join(folder, "main.tf"),
      `${head}\nresource "hirz_secret" "x" {\n  project = "a"\n  environment = "b"\n  name = "c"\n}\n`,
    );
    expect((await run(["validate"], {}, [1])).problems).toContain("Invalid Attribute Combination");
  }, 40_000);
});

test("a machine signs in with the token of its platform, and a server without encryption is refused", async () => {
  const machine = await boss.call(contract.machines.create, { body: { name: "Plan" } });
  const { slug } = await boss.call(contract.projects.create, { body: { name: "Signed" } });
  await boss.call(contract.projects.grant, {
    project: slug,
    body: { principal: { kind: "machine", id: machine.id }, role: "viewer" },
  });
  await boss.call(contract.machines.setMethod, { machine: machine.id, kind: "universal", body: {} });
  const secret = await boss.call(contract.machines.createClientSecret, { machine: machine.id, body: {} });
  const { run } = await workspace("terraform", {
    "main.tf": `${head}\ndata "hirz_project" "it" { slug = "${slug}" }\noutput "name" { value = data.hirz_project.it.name }\n`,
  });
  const by = { HIRZ_TOKEN: "", HIRZ_CLIENT_ID: secret.clientId, HIRZ_CLIENT_SECRET: secret.clientSecret };
  expect((await run(["apply", "-auto-approve"], by)).out).toContain('name = "Signed"');
  const open = await run(["plan"], { ...by, HIRZ_URL: "http://hirz.example" }, [1]);
  expect(open.problems.replaceAll(/\s+/g, " ")).toContain("is not encrypted");
}, 30_000);

test("the configuration in the guide, as it stands there", async () => {
  const { run } = await workspace("tofu", { "main.tf": samples("docs/terraform.md", "hcl").join("\n") });
  const password = `from-the-guide-${crypto.randomUUID()}`;
  await run(["apply", "-auto-approve"], { TF_VAR_password: password });
  expect((await read("shop", "prod", "PASSWORD")).value).toBe(password);
  await run(["destroy", "-auto-approve"], { TF_VAR_password: password });
}, 60_000);

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { samples } from "../support/guide";
import { scratch } from "../support/scratch";
import { languages } from "../support/sdk";
import { owner, type TestServer, testServer } from "../support/server";

/** Every sample on the page about libraries, inside the smallest program that it can stand in. */
const root = join(import.meta.dir, "../..");
const sdk = (path: string) => join(root, "sdks", path);
type Program = { files: (sample: string) => Record<string, string>; run: string; env?: Record<string, string> };
const programs: Record<string, Program> = {
  ts: {
    files: (sample) => ({ "main.ts": `const key: string = "new";\n${sample}\nprocess.exit(0);` }),
    run: `${process.execPath} main.ts`,
  },
  python: {
    files: (sample) => ({ "main.py": `key = "new"\n${sample}` }),
    run: "python3 main.py",
    env: { PYTHONPATH: sdk("python") },
  },
  go: {
    files: (sample) => ({
      "go.mod": `module sample\n\ngo 1.26\n\nrequire github.com/salemaljebaly/hirz/sdks/go v0.0.0\nreplace github.com/salemaljebaly/hirz/sdks/go => ${sdk("go")}\n`,
      "main.go": `package main\n\nimport ("context"; "log"; hirz "github.com/salemaljebaly/hirz/sdks/go")\n\nfunc main() {\nctx, key := context.Background(), "new"\n${sample}\nif err != nil { log.Fatal(err) }\nstop()\n_ = url\n}\n`,
    }),
    run: "go run .",
    env: { GOFLAGS: "-mod=mod" },
  },
  java: {
    files: (sample) => ({
      "Main.java": `import dev.hirz.Hirz;\nimport java.util.Map;\nclass Main { public static void main(String[] args) throws Exception {\nString key = "new";\n${sample}\n} }`,
    }),
    run: `java -cp "${sdk("java")}/target/classes:$(cat ${sdk("java")}/target/classpath)" Main.java`,
  },
  csharp: {
    files: (sample) => ({
      "Sample.csproj": `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="${sdk("dotnet")}/Hirz/Hirz.csproj" /></ItemGroup></Project>`,
      "Program.cs": `using Hirz;\nvar key = "new";\n${sample}`,
    }),
    run: "dotnet run",
    env: { DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1" },
  },
  ruby: {
    files: (sample) => ({ "main.rb": `key = "new"\n${sample}` }),
    run: `ruby -I ${sdk("ruby")}/lib main.rb`,
  },
  php: {
    files: (sample) => ({
      "main.php": `<?php\nrequire '${sdk("php")}/src/HirzError.php';\nrequire '${sdk("php")}/src/Hirz.php';\n$key = 'new';\n${sample}`,
    }),
    run: "php main.php",
  },
  rust: {
    files: (sample) => ({
      "Cargo.toml": `[package]\nname = "sample"\nversion = "0.0.0"\nedition = "2024"\n[dependencies]\nhirz = { path = "${sdk("rust")}" }\n`,
      "src/main.rs": `fn main() -> Result<(), Box<dyn std::error::Error>> {\nlet key = "new";\n${sample}\ndrop((url, watching));\nOk(())\n}`,
    }),
    run: "cargo run -q",
  },
};

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let token = "";
beforeAll(async () => {
  [server] = await Promise.all([testServer(), languages.java!.build!()]);
  boss = await owner(server);
  token = (await boss.call(contract.tokens.create, { body: { name: "Programs", days: 1 } })).token;
}, 120_000);
afterAll(() => server.stop());

test.concurrent.each(Object.entries(programs))(
  "%s",
  async (language, { files, run, env }) => {
    const { slug: project } = await boss.call(contract.projects.create, { body: { name: `For ${language}` } });
    const secrets = [{ name: "DATABASE_URL", value: "postgres://x" }];
    await boss.call(contract.secrets.write, { project, body: { environment: "dev", secrets } });
    const folder = scratch(`hirz-${language}`);
    for (const [name, text] of Object.entries(files(samples("docs/libraries.md", language).join("\n")))) {
      mkdirSync(join(folder, name, ".."), { recursive: true });
      writeFileSync(join(folder, name), text);
    }
    mkdirSync(join(folder, "node_modules/@hirz"), { recursive: true });
    symlinkSync(join(root, "packages/sdk"), join(folder, "node_modules/@hirz/sdk"));
    const done = await $`sh -c ${run}`
      .cwd(folder)
      .env({
        ...(process.env as Record<string, string>),
        ...{ HIRZ_URL: server.url, HIRZ_TOKEN: token, HIRZ_PROJECT: project, HIRZ_ENVIRONMENT: "dev" },
        ...env,
      })
      .quiet()
      .nothrow();
    const problems = done.stdout.toString() + done.stderr.toString();
    expect({ code: done.exitCode, problems: done.exitCode ? problems : "" }).toEqual({ code: 0, problems: "" });
    const query = { environment: "dev", reveal: true };
    const { value } = await boss.call(contract.secrets.get, { project, name: "API_KEY", query });
    expect(value).toBe("new");
  },
  300_000,
);

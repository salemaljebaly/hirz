import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { version } from "@hirz/config";
import { $ } from "bun";
import { runGuide } from "../support/guide";
import { scratch } from "../support/scratch";
import { runToken, sigstore } from "../support/services/sigstore";

/**
 * A release of this commit from end to end: built, signed by the real cosign as
 * the workflow would, checked the way the documentation says, and built again.
 * Only GitHub and Sigstore are stand-ins. That the real ones agree is seen with
 * the first tag.
 */
const root = join(import.meta.dir, "../..");
const folder = scratch("hirz-release");
const source = join(folder, "source");
const out = join(source, "dist/release");
const builder = "hirz-test-release";
const page = "docs/releases.md";
const tools = join(homedir(), ".cache/hirz-tools");
const env = {
  ...(process.env as Record<string, string>),
  BUILDX_BUILDER: builder,
  PATH: `${tools}:${process.env.PATH}`,
};
let registry: { id: string; at: string };
let signs: Awaited<ReturnType<typeof sigstore>>;
let downloads: ReturnType<typeof Bun.serve>;
const images = () => `${registry.at}/hirz`;

beforeAll(async () => {
  // This working tree as a commit with a tag, whatever is committed here.
  mkdirSync(source);
  await $`git ls-files -co --exclude-standard -z | xargs -0 ls -d 2>/dev/null | tar -cf - -T - | tar -xf - -C ${source}`
    .cwd(root)
    .quiet();
  const me = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.hooksPath=/dev/null"];
  await $`git init -q && git add -A && git ${me} commit -qm release && git ${me} tag v${version}`.cwd(source).quiet();
  await $`bun install --frozen-lockfile`.cwd(source).quiet();

  if (!existsSync(join(tools, "cosign")))
    await $`go install github.com/sigstore/cosign/v3/cmd/cosign@v3.1.7`.env({ ...env, GOBIN: tools }).quiet();
  await $`docker run --rm --privileged tonistiigi/binfmt --install arm64`.quiet();
  const proxy = process.env.HTTPS_PROXY ? `,env.HTTPS_PROXY=${process.env.HTTPS_PROXY}` : "";
  await $`docker buildx rm -f ${builder}`.quiet().nothrow();
  await $`docker buildx create --name ${builder} --driver docker-container --driver-opt ${`network=host${proxy}`}`.quiet();
  await $`docker buildx inspect --bootstrap ${builder}`.quiet();
  const [inside, ca] = [`buildx_buildkit_${builder}0`, process.env.NODE_EXTRA_CA_CERTS];
  if (ca) await $`docker cp -q ${ca} ${inside}:/etc/ssl/certs/ca-certificates.crt && docker restart ${inside}`.quiet();

  const id = (await $`docker run -d -p 127.0.0.1::5000 registry:3`.quiet().text()).trim();
  const [, port] = (await $`docker port ${id} 5000`.quiet().text()).trim().split(":");
  registry = { id, at: `localhost:${port}` };
  signs = await sigstore(folder);
  downloads = Bun.serve({
    port: 0,
    fetch: ({ url }) => new Response(Bun.file(join(out, new URL(url).pathname.split("/").at(-1)!))),
  });
}, 600_000);
afterAll(async () => {
  downloads?.stop(true);
  signs?.stop();
  if (registry) await $`docker rm -fv ${registry.id}`.quiet().nothrow();
  await $`docker buildx rm -f ${builder}`.quiet().nothrow();
}, 60_000);

/** Cosign as somebody has it, which trusts the stand-in instead of the public Sigstore. */
const cosign = () => `exec ${join(tools, "cosign")} "$@" --trusted-root ${signs.trust}`;
const published = () => `http://localhost:${downloads.port}`;
const check = (more: Record<string, string> = {}) =>
  runGuide(page, {
    part: "Check a file",
    replace: { "https://github.com/salemaljebaly/hirz/releases/latest/download": published(), ...more },
    programs: { cosign: cosign() },
  });

test("the release is built, sent and signed", async () => {
  await $`bun run release --push ${images()}`.cwd(source).env(env).quiet();
  const sign = async (claims: Partial<Parameters<typeof runToken>[0]>) => {
    const usual = { repository: "salemaljebaly/hirz", workflow: ".github/workflows/release.yml" };
    const token = join(folder, "token");
    writeFileSync(token, runToken({ ...usual, ref: `refs/tags/v${version}`, sha: "0".repeat(40), ...claims }));
    const place = `--signing-config ${signs.services} --trusted-root ${signs.trust} --identity-token ${token}`;
    await $`sh deploy/sign ${out} ${images()}`
      .cwd(source)
      .env({ ...env, HIRZ_SIGSTORE: place })
      .quiet();
  };
  // Somebody else's workflow can sign too. It does not pass for ours.
  await sign({ repository: "somebody/else" });
  await expect(check()).rejects.toThrow("no matching CertificateIdentity");
  await sign({});
}, 900_000);

test("the check of the guide passes for each file and image, and for nothing that was changed", async () => {
  expect((await check())[0]!.said).toContain("Verified OK");
  const sums = readFileSync(join(out, "SHA256SUMS"), "utf8").trim().split("\n");
  const names = sums.map((line) => line.split("  ")[1]!);
  for (const one of ["hirz-server.tar.gz", "hirz-chart.tgz", "hirz-linux-x64", "hirz-darwin-arm64", "hirz.cdx.json"])
    expect(names).toContain(one);
  await $`sha256sum -c --quiet SHA256SUMS`.cwd(out).quiet();
  for (const name of [...names, "SHA256SUMS"].filter((one) => one !== "install.sh"))
    expect((await check({ "install.sh": name }))[0]!.said).toContain("Verified OK");

  const install = readFileSync(join(out, "install.sh"));
  writeFileSync(join(out, "install.sh"), `${install}\n# one more line`);
  await expect(check()).rejects.toThrow("failed to verify");
  writeFileSync(join(out, "install.sh"), install);

  for (const image of ["server", "web", "tools", "database", "cli", "operator"]) {
    const [{ said }] = (await runGuide(page, {
      part: "Check an image",
      replace: { "ghcr.io/salemaljebaly/hirz/server:0.1.0": `${images()}/${image}:${version}` },
      programs: { cosign: cosign() },
    })) as unknown as [{ said: string }];
    expect(said).toContain("The code-signing certificate was verified");
  }
}, 120_000);

test("what is signed names every image by its digest, down to the last file", async () => {
  const digests = (await Bun.file(join(out, "images.json")).json()) as Record<string, string>;
  const inside = async (file: string, name: string) => $`tar -xzOf ${join(out, file)} ${name}`.quiet().text();
  const compose = await inside("hirz-server.tar.gz", "compose.yaml");
  const used = [...compose.matchAll(/^ +image: (.*)$/gm)].map(([, image]) => image!);
  expect(used.length).toBeGreaterThan(5);
  for (const image of used) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  expect(compose).toContain(`/server:\${HIRZ_VERSION:-latest}@${digests.server}`);
  for (const [file, name] of [
    ["hirz-chart.tgz", "hirz"],
    ["hirz-operator-chart.tgz", "hirz-operator"],
  ] as const) {
    const made = await $`helm template ${name} ${join(out, file)} --set url=https://secrets.example.com`.quiet().text();
    const images = [...made.matchAll(/image: "?([^\s"]+)/g)].map(([, image]) => image!);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      const [, target, digest] = /^ghcr\.io\/salemaljebaly\/hirz\/(\w+):[\w.]+@(sha256:\w+)$/.exec(image)!;
      expect(digest).toBe(digests[target!]!);
    }
  }
  const bill = await Bun.file(join(out, "hirz.cdx.json")).json();
  const parts = bill.components.map((one: { name: string }) => one.name);
  for (const name of ["hono", "next", "pg", "patroni", "postgres"]) expect(parts).toContain(name);
  // What only builds or tests is not inside.
  expect(parts).not.toContain("playwright-core");
});

test("somebody else builds the same bytes from the same commit", async () => {
  const sums = readFileSync(join(out, "SHA256SUMS"), "utf8");
  // Nothing of the first build is left to take from.
  await $`docker buildx prune --builder ${builder} -af`.quiet();
  const elsewhere = scratch("hirz-somewhere-else");
  await runGuide(page, {
    part: "Build it yourself",
    folder: elsewhere,
    replace: {
      "--branch v0.1.0 https://github.com/salemaljebaly/hirz": `--branch v${version} ${source} hirz`,
      "https://github.com/salemaljebaly/hirz/releases/download/v0.1.0": published(),
    },
    // The builder of this test, which knows the way out of this machine.
    programs: { docker: `[ "$2" != create ] || exit 0\nexec ${Bun.which("docker")} "$@"` },
    env,
  });
  expect(readFileSync(join(elsewhere, "hirz/dist/release/SHA256SUMS"), "utf8")).toBe(sums);
}, 900_000);

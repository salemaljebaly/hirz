import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { parse } from "yaml";
import { signature } from "../apps/api/src/modules/events/send";
import { parse as parseCommand } from "../apps/cli/src/command";
import { readJobs } from "../apps/cli/src/commands/agent";
import { commands } from "../apps/cli/src/main";
import { inject } from "../apps/operator/src/inject";
import { LeaseSpec, PullSpec, PushSpec } from "../apps/operator/src/schema";
import { stepsFor } from "../apps/web/lib/docs/deploy";
import { englishOnly, inOrder } from "../apps/web/lib/docs/pages";
import { blocksOf, samples } from "./support/guide";
import { scratch } from "./support/scratch";

const root = `${import.meta.dir}/..`;
const pages = ["README.md", ...new Bun.Glob("docs/**/*.md").scanSync(root)];
const read = (page: string) => readFileSync(join(root, page), "utf8");
test("every link leads somewhere, also to a heading", () => {
  // A heading keeps the name it has in English, so that a link works in both languages.
  const anchors = (page: string) =>
    [...read(page.replace("docs/ar/", "docs/")).matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
      title!
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .replaceAll(" ", "-"),
    );
  const lost = pages.flatMap((page) =>
    [...read(page).matchAll(/\]\((?!https?:|<)([^)]+)\)/g)]
      .map(([, link]) => link!.split("#"))
      .filter(([file, heading]) => {
        const target = file ? join(dirname(page), file) : page;
        return !existsSync(join(root, target)) || (heading && !anchors(target).includes(heading));
      })
      .map((link) => `${page}: ${link.join("#")}`),
  );
  expect(lost).toEqual([]);
});

test("the examples are ones that the programs take", () => {
  const file = join(scratch("hirz-docs"), "agent.yaml");
  writeFileSync(file, samples("docs/agent.md", "yaml")[0]!);
  expect(readJobs(file)).toBeTruthy();
  const objects = Object.fromEntries(
    samples("docs/kubernetes.md", "yaml")
      .map((text) => parse(text))
      .map((one) => [one.kind, one]),
  );
  for (const [kind, schema] of Object.entries({ HirzSecret: PullSpec, HirzPush: PushSpec, HirzLease: LeaseSpec }))
    expect({ kind, problem: schema.safeParse(objects[kind].spec).error }).toEqual({ kind, problem: undefined });
  expect(inject(objects.Pod, { server: "https://hirz.example.com", image: "hirz/cli" }).length).toBeGreaterThan(0);
});

test("the settings for a database of your own are ones that the chart takes", async () => {
  const text = samples("docs/deploy/kubernetes.md", "yaml").find((one) => one.startsWith("database:"))!;
  const file = join(scratch("hirz-docs"), "values.yaml");
  writeFileSync(file, `url: https://secrets.example.com\n${text}`);
  const helm = process.env.HELM ?? "helm";
  const made = await $`${helm} template hirz deploy/kubernetes/server -f ${file}`.cwd(root).quiet().text();
  expect(made).toContain("DATABASE_URL");
  expect(made).not.toContain("kind: StatefulSet");
});

test("what the page puts together for a reader is what the chart and the scripts take", async () => {
  const wish = { domain: "secrets.acme.dev", backups: true, ingress: "traefik", safe: false } as const;
  const file = join(scratch("hirz-docs"), "values.yaml");
  writeFileSync(file, stepsFor({ place: "kubernetes", ...wish })[0]!.text);
  const helm = process.env.HELM ?? "helm";
  const made = await $`${helm} template hirz deploy/kubernetes/server -f ${file}`.cwd(root).quiet().text();
  expect(made).toContain("ingressClassName: traefik");
  expect(made).toContain("host: secrets.acme.dev");
  const { kind, spec } = made
    .split(/^---$/m)
    .map((one) => parse(one))
    .find((one) => one?.kind === "StatefulSet");
  expect({ kind, replicas: spec.replicas }).toEqual({ kind: "StatefulSet", replicas: 1 });
  const scripts = { server: "deploy/server/install.sh", google: "deploy/google-cloud/hirz.sh" } as const;
  for (const [place, script] of Object.entries(scripts)) {
    const text = stepsFor({ place: place as keyof typeof scripts, ...wish })
      .map((step) => step.text)
      .join("\n");
    expect(text).toContain("--domain secrets.acme.dev");
    expect(read(script)).toMatch(/^ *--domain\) domain=\$2/m);
  }
  expect(stepsFor({ place: "aws", ...wish })[1]!.text).toContain("Domain=secrets.acme.dev");
  expect(read("deploy/aws/hirz.yaml")).toMatch(/^Parameters:[\s\S]*^ {2}Domain:/m);
});

test("the program in the guide knows a message of ours from any other", async () => {
  const { fromHirz } = await import(`data:text/javascript,${encodeURIComponent(samples("docs/syncs.md", "js")[0]!)}`);
  const key = `whsec_${Buffer.from("a key of thirty-two bytes, or so").toString("base64")}`;
  const now = Math.floor(Date.now() / 1000);
  const headers = (seconds: number) => ({
    "webhook-id": "1",
    "webhook-timestamp": String(seconds),
    "webhook-signature": signature({ key }, "1", seconds, "{}"),
  });
  expect(fromHirz(headers(now), "{}", key)).toBe(true);
  expect(fromHirz(headers(now), "{ }", key)).toBe(false);
  expect(fromHirz(headers(now - 600), "{}", key)).toBe(false);
});

test("a sample is a script that runs, a file, or a language with a test of its own", () => {
  // `text` is something to look at, such as a line of a file that exists already. `powershell` is for Windows only,
  // where nothing was tried yet: the pages say so, and `bun run docs` lists it.
  const known =
    "sh yaml jsonc json dockerfile hcl js ts python go java csharp ruby php rust ini caddyfile powershell text".split(
      " ",
    );
  const odd = pages.flatMap((page) =>
    blocksOf(read(page))
      .filter(({ language }) => !known.includes(language))
      .map(({ language, text }) => `${page}: ${language || "no language"}: ${text.split("\n")[0]}`),
  );
  expect(odd).toEqual([]);
});

test("every command of ours that a page names exists, with those options", () => {
  const wrong = pages.flatMap((page) =>
    [...read(page).matchAll(/`(hirz (?!<)[^`]+)`/g)].flatMap(([, text]) => {
      const [name, ...rest] = text!.split(" | ")[0]!.split(/\s+/).slice(1);
      const it = commands.find((one) => one.name === name);
      try {
        if (!it) throw new Error("There is no such command.");
        // An option at the end stands for itself, without its value.
        const last = rest.at(-1)!;
        const bare = last?.startsWith("--") && it.options?.[last.slice(2)]?.type === "string";
        parseCommand(it, bare ? [...rest, "x"] : rest);
        return [];
      } catch (error) {
        return [`${page}: ${text}: ${(error as Error).message}`];
      }
    }),
  );
  expect(wrong).toEqual([]);
});

test("every page can be reached from the list at the side", () => {
  const listed = inOrder.map((slug) => (slug === "" ? "docs/README.md" : `docs/${slug}`));
  const lost = pages.filter(
    (page) =>
      page.startsWith("docs/") &&
      !page.startsWith("docs/decisions/") &&
      !page.startsWith("docs/ar/") &&
      !listed.some((one) => [one, `${one}.md`, `${one}/README.md`].includes(page)),
  );
  expect(lost).toEqual([]);
  for (const one of listed) expect(pages.some((page) => page.startsWith(one)) || one).toBe(true);
});

test("every page says the same in Arabic", () => {
  const english = pages.filter((page) => {
    const slug = page.replace(/^docs\/|(\/?README)?\.md$/g, "");
    return page.startsWith("docs/") && !page.startsWith("docs/ar/") && !englishOnly(slug);
  });
  const twin = (page: string) => page.replace("docs/", "docs/ar/");
  expect(pages.filter((page) => page.startsWith("docs/ar/")).sort()).toEqual(english.map(twin).sort());
  // What a page is made of: its headings, its samples, the parts that a reader can try, and the rows of its tables.
  const parts = (page: string) => {
    const text = read(page);
    const prose = text.replace(/^```[\s\S]*?^```$/gm, "");
    return {
      headings: [...prose.matchAll(/^(#+) /gm)].map(([, level]) => level!.length),
      samples: blocksOf(text),
      marks: [...prose.matchAll(/^<!-- .+ -->$/gm)].map(String),
      rows: [...prose.matchAll(/^\|/gm)].length,
      steps: [...prose.matchAll(/^\d+\. /gm)].length,
    };
  };
  for (const page of english) expect({ page, ...parts(twin(page)) }).toEqual({ page, ...parts(page) });
});

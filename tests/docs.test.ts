import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { signature } from "../apps/api/src/modules/events/send";
import { readJobs } from "../apps/cli/src/commands/agent";
import { inject } from "../apps/operator/src/inject";
import { PullSpec, PushSpec } from "../apps/operator/src/schema";

const root = `${import.meta.dir}/..`;
const pages = ["README.md", ...new Bun.Glob("docs/**/*.md").scanSync(root)];
const read = (page: string) => readFileSync(join(root, page), "utf8");
/** The examples of a page in one language. */
const examples = (page: string, language: string) =>
  [...read(page).matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"))].map(([, text]) => text!);

test("every link leads somewhere, also to a heading", () => {
  const anchors = (page: string) =>
    [...read(page).matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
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
  const file = join(mkdtempSync(join(tmpdir(), "hirz-docs-")), "agent.yaml");
  writeFileSync(file, examples("docs/agent.md", "yaml")[0]!);
  expect(readJobs(file)).toBeTruthy();
  const [pull, push, pod] = examples("docs/kubernetes.md", "yaml").map((text) => parse(text));
  expect(PullSpec.safeParse(pull.spec).error).toBeUndefined();
  expect(PushSpec.safeParse(push.spec).error).toBeUndefined();
  expect(inject(pod, { server: "https://hirz.example.com", image: "hirz/cli" }).length).toBeGreaterThan(0);
});

test("the program in the guide knows a message of ours from any other", async () => {
  const { fromHirz } = await import(`data:text/javascript,${encodeURIComponent(examples("docs/syncs.md", "js")[0]!)}`);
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

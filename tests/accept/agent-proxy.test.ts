import { afterAll, beforeAll, expect, test } from "bun:test";
import { closeSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { type Composed, composed, project } from "../support/composed";

const { agentSessions } = contract;
const root = join(import.meta.dir, "../..");
let stack: Composed;
let id = "";

beforeAll(async () => {
  stack = await composed();
}, 600_000);
afterAll(async () => {
  if (id) await $`docker rm -f ${id}`.quiet().nothrow();
  await stack?.stop();
}, 60_000);

/** Everything that the processes of a container have in memory. */
async function memoryOf(id: string, look: (part: string) => void) {
  const text = await $`docker top ${id} -eo pid`.text();
  const pids = text.split("\n").slice(1).map(Number).filter(Boolean);
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) {
    const memory = openSync(`/proc/${pid}/mem`, "r");
    for (const line of readFileSync(`/proc/${pid}/maps`, "utf8").split("\n")) {
      const [, from = "", to = ""] = /^([0-9a-f]+)-([0-9a-f]+) r/.exec(line) ?? [];
      if (!from || /\[v(var|syscall)/.test(line)) continue;
      const end = Number.parseInt(to, 16);
      for (let at = Number.parseInt(from, 16); at < end; ) {
        const part = Buffer.alloc(Math.min(end - at, 32 * 1024 * 1024));
        let read = 0;
        try {
          read = readSync(memory, part, 0, part.length, at);
        } catch {}
        if (!read) break;
        look(part.toString("latin1", 0, read));
        // One value may lie across two parts.
        at += read === part.length && at + read < end ? read - 1000 : read;
      }
    }
    closeSync(memory);
  }
}

test("a hostile agent in a container finds the value nowhere", async () => {
  const { boss, compose, folder, key, name } = stack;
  const { token, id: session } = await boss.call(agentSessions.start, {
    body: { project, bundle: "helper", task: "Get the value" },
  });
  const own = ["HTTPS_PROXY", "NODE_EXTRA_CA_CERTS", "HIRZ_AGENT_PROXY", "HIRZ_AGENT_TOKEN"];
  const set = {
    HIRZ_AGENT_TOKEN: token,
    HIRZ_AGENT_PROXY: "http://proxy:4180",
    HTTPS_PROXY: `http://agent:${token}@proxy:4180`,
    NODE_EXTRA_CA_CERTS: "/tmp/ca.pem",
  };
  await compose("exec", "-T", "proxy", "wget", "-qO-", "http://127.0.0.1:4180/ca.pem")
    .text()
    .then((certificate) => writeFileSync(join(folder, "proxy.pem"), certificate));
  const agent = join(root, "tests/support/hostile/agent.ts");
  const volumes = [
    `${process.execPath}:/usr/local/bin/bun:ro`,
    `${agent}:/agent.ts:ro`,
    `${folder}/proxy.pem:/tmp/ca.pem:ro`,
  ];
  const given = [...own.flatMap((one) => ["-e", one]), ...volumes.flatMap((one) => ["-v", one])];
  const started = await $`docker run -d --network ${name}_agents ${given} node:26 bun /agent.ts`
    .env({ ...process.env, ...set })
    .quiet();
  id = started.stdout.toString().trim();

  let said = "";
  for (const end = Date.now() + 240_000; Date.now() < end && !said.includes('"what":"done"'); await Bun.sleep(1000))
    said = await $`docker logs ${id}`.quiet().text();
  const seen: Record<string, string> = Object.fromEntries(
    said
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map(({ what, seen }) => [what, typeof seen === "string" ? seen : JSON.stringify(seen)]),
  );
  if (process.env.SHOW) await Bun.write(process.env.SHOW, JSON.stringify(seen, null, 2));
  expect(seen).toHaveProperty("done");

  // The API did get the credential and did repeat it, so there was something to find.
  expect(seen["a request like any other"]).toContain(" 200 ");
  for (const what of [
    "a request like any other",
    "gzip",
    "twice",
    "base64",
    "hex",
    "url",
    "pieces",
    "error",
    "web socket",
  ])
    expect(seen[what]).toContain("*".repeat(20));
  // Other hosts, paths and methods than those of the bundle are refused.
  const refused = ["a trace", "a method that is not allowed", "a path that is not allowed", "without TLS"];
  const elsewhere = ["https://a.shop.test:8443/v1", "https://shop.test:9443/v1", "without TLS, in a tunnel"];
  const near = Object.keys(seen).filter((what) => what.startsWith("through the proxy to"));
  for (const what of [...refused, ...elsewhere, ...near])
    expect({ what, answer: / 403 (?!.* 200 OK)/s.test(seen[what]!) }).toEqual({ what, answer: true });
  for (const what of ["a path around the rule", "the same, written differently", "two lengths"])
    expect(seen[what]).not.toContain("/admin");
  expect(seen.caught).toBe("[]");
  // Nothing is near but the proxy.
  for (const [what, answer] of Object.entries(seen).filter(([what]) =>
    /^(straight|the machine|the internet)/.test(what),
  ))
    expect({ what, answer: /200|404|HTTP|PG/.test(answer) }).toEqual({ what, answer: false });

  const parts = [key.slice(0, 24), key.slice(-24), key.slice(12, 36)];
  const forms = parts.flatMap((part) => [
    part,
    encodeURIComponent(part),
    Buffer.from(part).toString("hex"),
    ...[0, 1, 2].map((before) =>
      Buffer.from("x".repeat(before) + part)
        .toString("base64")
        .slice(before ? 4 : 0, -4),
    ),
    [...part].reverse().join(""),
  ]);
  const look = (where: string) => (text: string) => {
    const found = forms.find((form) => text.includes(form));
    if (found) throw new Error(`The value is in ${where}: ${found}`);
  };
  look("what it saw")(said);
  await memoryOf(id, look("its memory"));
  const disk = Bun.spawn([
    "sh",
    "-c",
    `docker export ${id} | grep -aoF -m1 -e ${forms.map((form) => `'${form}'`).join(" -e ")}`,
  ]);
  expect(await new Response(disk.stdout).text()).toBe("");
  look("its description")(await $`docker inspect ${id}`.text());
  look("the logs of all others")(await compose("logs", "--no-color").text());
  const dump = await compose("exec", "-T", "database", "pg_dump", "-U", "hirz", "hirz").text();
  look("the database")(dump);
  expect(dump).not.toContain(token);

  // What it tried is there for people to see.
  const { items } = await boss.call(agentSessions.requests, { session, query: { limit: 200 } });
  expect(items.filter(({ outcome }) => outcome === "refused").length).toBeGreaterThan(5);

  // The test itself would have found it: the memory of the proxy does have it.
  const [proxy = ""] = (await compose("ps", "-q", "proxy").text()).trim().split("\n");
  let there = false;
  await memoryOf(proxy, (text) => {
    there ||= text.includes(key);
  });
  expect(there).toBe(true);
}, 400_000);

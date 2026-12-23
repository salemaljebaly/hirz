import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { type Found, logFormat, patchOptions, scanPatch } from "@hirz/scan";
import { fileAt, Pack, PackProblem, scanHistory } from "@hirz/scan/git";
import { gitServer } from "../../../../tests/support/git-server";
import { repository } from "../../../../tests/support/repository";
import type { ProviderError } from "../http";
import { bring, lookAt, type Remote, type Wish } from "./git";

const made: { remove(): void }[] = [];
afterAll(() => {
  for (const one of made) one.remove();
});
const fresh = () => {
  const one = repository();
  made.push(one);
  return one;
};
const secret = () => `ghp_${randomBytes(27).toString("hex").slice(0, 36)}`;
type Server = ReturnType<typeof gitServer>;
const remoteOf = (server: Server, name = "shop"): Remote => ({
  provider: "Host",
  url: `https://host.example/${name}.git`,
  headers: async () => ({ authorization: `Basic ${btoa("me:right")}` }),
  send: (url, init) => server.answer(new Request(url, init)),
});
async function packOf(remote: Remote, wish: Partial<Wish> = {}) {
  const outline = await lookAt(remote);
  const parts: Buffer[] = [];
  const wanted = { want: [...new Set(Object.values(outline.heads))], have: [], largest: 1_000_000 };
  for await (const part of bring(remote, outline, { ...wanted, signal: AbortSignal.timeout(20_000), ...wish }))
    parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}
const brief = (all: Pick<Found, "commit" | "path" | "value" | "line">[]) =>
  all.map(({ commit, path, line, value }) => `${commit} ${path}:${line} ${value}`).sort();

for (const older of [false, true])
  test(`reads a history like git itself does${older ? ", also from a server that is old" : ""}`, async () => {
    const shop = fresh();
    const server = gitServer({ shop }, { password: "right", older });
    const remote = remoteOf(server);
    expect((await lookAt(remote)).heads).toEqual({});

    // One long file that changes a little each time is sent as a chain of changes.
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i} ${randomBytes(12).toString("hex")}`);
    for (let i = 0; i < 25; i++) {
      lines[i * 7] = i % 5 ? `changed ${i}` : `token = "${secret()}"`;
      shop.write("src/deep/long.ts", lines.join("\n"));
      if (i === 3) shop.write("ä folder/app.env", `API_TOKEN=${secret()}\n`);
      if (i === 4) shop.write("picture.bin", `\0\0${secret()}`);
      if (i === 6) shop.git("mv", "ä folder", "moved");
      if (i === 10) shop.git("checkout", "-q", "-b", "side");
      shop.commit(`change ${i}`, i % 2 ? "Ada Example" : "Björn");
      if (i === 13) shop.git("checkout", "-q", "main");
    }
    shop.git("merge", "-q", "-X", "ours", "--no-edit", "side");
    shop.git("tag", "-a", "v1", "-m", "first");
    shop.git("checkout", "-q", "--orphan", "other");
    shop.git("rm", "-rfq", ".");
    shop.write("other.env", `PASSWORD=${secret()}\n`);
    shop.commit("another beginning");
    shop.git("tag", "gone");
    shop.git("checkout", "-q", "main");
    shop.git("branch", "-q", "-D", "other");
    shop.git("repack", "-qadf", "--depth=50");

    const outline = await lookAt(remote);
    expect(outline.version).toBe(older ? 0 : 2);
    expect(outline.main).toBe(shop.git("rev-parse", "main"));
    expect(Object.keys(outline.heads).sort()).toEqual([
      "refs/heads/main",
      "refs/heads/side",
      "refs/tags/gone",
      "refs/tags/v1",
    ]);
    const pack = await Pack.open(await packOf(remote));
    const names = Array.from({ length: pack.count }, (_, one) => pack.hash(one)).sort();
    expect(names).toEqual(shop.git("rev-list", "--objects", "--all", "--no-object-names").split("\n").sort());

    const { leaks, commits } = await scanHistory(pack);
    expect(commits).toBe(Number(shop.git("rev-list", "--all", "--count")));
    // The other way to read it, which `hirz scan --history` takes, says the same.
    const child = Bun.spawn(
      [
        "git",
        "-C",
        shop.folder,
        "-c",
        "core.quotePath=false",
        "log",
        "--all",
        "--reverse",
        "--date-order",
        logFormat,
        ...patchOptions,
      ],
      { env: shop.env, stdout: "pipe" },
    );
    const other = new Map<string, Found>();
    for await (const one of scanPatch(child.stdout)) {
      const key = `${one.path} ${one.value}`;
      if (!other.has(key)) other.set(key, one);
    }
    // A file that only moved is no news, because its content is known.
    const known = [...other.values()].filter(({ path }) => path !== "moved/app.env");
    expect(brief(leaks)).toEqual(brief(known));
    expect(leaks.length).toBeGreaterThan(5);
    expect(leaks.find(({ path }) => path === "ä folder/app.env")).toMatchObject({ author: "Ada Example", line: 1 });
    expect(new Set(server.asked.map(({ user }) => user))).toEqual(new Set(["me"]));
  }, 60_000);

test("brings only what is new, also after somebody rewrote the history", async () => {
  const shop = fresh();
  const remote = remoteOf(gitServer({ shop }));
  shop.write("a.env", `TOKEN=${secret()}\n`);
  shop.write(".hirz-allow", "first\n");
  const first = shop.commit("first");
  const value = secret();
  shop.write("b.env", `TOKEN=${value}\n`);
  const second = shop.commit("second");

  const pack = await Pack.open(await packOf(remote, { want: [second], have: [first] }));
  expect(pack.count).toBe(3);
  expect((await scanHistory(pack)).leaks).toMatchObject([{ path: "b.env", value, commit: second }]);
  expect([fileAt(pack, second, "b.env"), fileAt(pack, second, "c.env")]).toEqual([`TOKEN=${value}\n`, null]);
  // It is as it was, so it was not sent.
  expect([fileAt(pack, second, ".hirz-allow"), fileAt(pack, first, "a.env")]).toEqual([undefined, undefined]);

  shop.write("b.env", "nothing\n");
  shop.git("add", "-A");
  shop.git("commit", "-q", "--amend", "-m", "rewritten");
  const third = shop.git("rev-parse", "HEAD");
  shop.git("reflog", "expire", "--expire=now", "--all");
  shop.git("gc", "-q", "--prune=now");
  const rewritten = await Pack.open(await packOf(remote, { want: [third], have: [second, first] }));
  expect((await scanHistory(rewritten)).commits).toBe(1);
}, 60_000);

test("leaves large files where they are, and can bring only the end of a history", async () => {
  const shop = fresh();
  const remote = remoteOf(gitServer({ shop }));
  shop.git("config", "uploadpack.allowFilter", "true");
  for (let i = 0; i < 6; i++) {
    shop.write("a.env", `TOKEN=${secret()}\n`);
    if (i === 5) shop.write("large.txt", randomBytes(400_000).toString("hex"));
    shop.commit(`change ${i}`);
  }
  const small = await packOf(remote, { largest: 100_000 });
  expect(small.length).toBeLessThan(20_000);
  expect((await scanHistory(await Pack.open(small))).leaks.length).toBe(6);
  const end = await scanHistory(await Pack.open(await packOf(remote, { depth: 2 })));
  expect([end.commits, end.leaks.length]).toEqual([2, 2]);
}, 60_000);

test("understands a pack that names what it builds on, in any order", async () => {
  const shop = fresh();
  for (let i = 0; i < 12; i++) {
    shop.write("long.txt", Array.from({ length: 300 }, (_, k) => `${k} ${k === i ? "here" : k * 7919}`).join("\n"));
    shop.commit(`change ${i}`);
  }
  const names = shop.git("rev-list", "--objects", "--all", "--no-object-names");
  const pack = Bun.spawnSync(["git", "-C", shop.folder, "pack-objects", "--stdout", "-q", "--no-reuse-delta"], {
    env: shop.env,
    stdin: Buffer.from(`${names}\n`),
  }).stdout;
  const read = await Pack.open(new Uint8Array(pack));
  expect(Array.from({ length: read.count }, (_, one) => read.hash(one)).sort()).toEqual(names.split("\n").sort());
}, 60_000);

test("a pack that is broken or made to harm ends in a plain error", async () => {
  const shop = fresh();
  for (let i = 0; i < 8; i++) {
    shop.write("long.txt", Array.from({ length: 200 }, (_, k) => `${k} ${k < i ? "here" : k * 7919}`).join("\n"));
    shop.commit(`change ${i}`);
  }
  shop.git("repack", "-qadf");
  const good = await packOf(remoteOf(gitServer({ shop })));
  const signed = (bytes: Buffer) => {
    new Bun.CryptoHasher("sha1")
      .update(bytes.subarray(0, -20))
      .digest()
      .copy(bytes, bytes.length - 20);
    return bytes;
  };
  const failures = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const bad = Buffer.from(good);
    bad[4 + ((i * 7919) % (bad.length - 24))]! ^= 1 << (i % 8);
    // It fits its own sum, so only what it says can give it away.
    await Pack.open(signed(bad))
      .then((pack) => scanHistory(pack))
      .catch((error) => failures.add((error as Error).name));
  }
  expect([...failures]).toEqual([PackProblem.name]);
  expect(Pack.open(good.subarray(0, -30))).rejects.toThrow("did not arrive whole");
  expect(Pack.open(Buffer.from("<html>"))).rejects.toThrow("no pack");
  expect(Pack.open(good, AbortSignal.abort())).resolves.toBeDefined();
}, 60_000);

test("says what is wrong at the other side", async () => {
  const shop = fresh();
  shop.write("a", "a");
  const head = shop.commit("a");
  const server = gitServer({ shop }, { password: "right" });
  const problem = (work: Promise<unknown>) =>
    work.then(
      () => "none",
      ({ status, code }: ProviderError) => `${status} ${code}`,
    );
  const remote = remoteOf(server);
  expect(await problem(lookAt({ ...remote, headers: async () => ({}) }))).toBe("401 401");
  expect(await problem(lookAt(remoteOf(server, "other")))).toBe("404 404");
  const saying = (text: string | null) => ({ ...remote, send: async () => new Response(text) });
  for (const text of ["<html>Sign in</html>", "0010half", ""])
    expect(await problem(lookAt(saying(text)))).toBe("0 no_answer");
  expect(await problem(lookAt(saying("000eERR no way")))).toBe("403 refused");
  // The connection ended in the middle.
  const half: Remote = {
    ...remote,
    async send(url, init) {
      const answer = await server.answer(new Request(url, init));
      return init?.method === "POST" && String(init.body).includes("command=fetch")
        ? new Response((await answer.arrayBuffer()).slice(0, 60))
        : answer;
    },
  };
  expect(await problem(packOf(half, { want: [head] }))).toBe("0 no_answer");
}, 60_000);

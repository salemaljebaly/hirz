import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { sshConfig } from "@hirz/broker";
import { contract } from "@hirz/contracts";
import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { AwsV4Signer } from "aws4fetch";
import { $ } from "bun";
import { z } from "zod";
import { type AgentBench, agentBench, canary, strangeApi } from "../support/agents";
import { until } from "../support/cli";
import { ownCertificate } from "../support/composed";
import { container } from "../support/container";
import { ask } from "../support/customer";
import { scratch } from "../support/scratch";

const { agentSessions } = contract;
const stops: (() => unknown)[] = [];
const big = 40 * 1024 * 1024;
let bench: AgentBench;
let gate: () => void = () => {};
beforeAll(async () => {
  const api = await strangeApi((request, answer) => {
    const key = String(request.headers.authorization);
    if (request.url === "/v1/upload") {
      const hash = createHash("sha256");
      let size = 0;
      request.on("data", (part) => {
        size += part.length;
        hash.update(part);
      });
      request.on("end", () => answer.end(JSON.stringify({ size, hash: hash.digest("hex") })));
      return true;
    }
    if (request.url === "/v1/download") {
      const piece = Buffer.alloc(1024 * 1024, "x");
      void (async () => {
        for (let i = 0; i < big / piece.length; i++)
          if (!answer.write(piece)) await new Promise((done) => answer.once("drain", done));
        answer.end(`the key was ${key}`);
      })();
      return true;
    }
    if (request.url === "/v1/events") {
      answer.writeHead(200, { "content-type": "text/event-stream" });
      answer.write("data: one\n\n");
      gate = () => answer.end(`data: ${key.slice(0, 20)}`, () => {}) && undefined;
      return true;
    }
    if (request.url === "/v1/split") {
      // The value comes back in two pieces, and neither has all of it.
      answer.write(`a ${key.slice(0, 25)}`);
      setTimeout(() => answer.end(`${key.slice(25)} b`), 100);
      return true;
    }
    if (request.url === "/v1/packed") {
      answer.writeHead(200, { "content-encoding": "gzip", "x-key": key });
      answer.end(gzipSync(`packed ${key} ${Buffer.from(key).toString("base64")}`));
      return true;
    }
  });
  bench = await agentBench({ api });
}, 60_000);
afterAll(async () => {
  await bench?.stop();
  for (const stop of stops) await stop();
}, 60_000);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const onHost = async (image: string, mounts: string[], ...command: string[]) => {
  const run = await $`docker run --rm -i --network host ${mounts} ${image} ${command}`.quiet().nothrow();
  return { code: run.exitCode, out: run.stdout.toString(), problems: run.stderr.toString() };
};

test("HTTP: large bodies and streams pass, and the value is covered in all of them", async () => {
  const { service, bundle, start, curl, url, key, folder, port, certificate } = bench;
  await bundle("http", [(await service("shop")).id]);
  const { token } = await start("http");
  const file = join(folder, "large");
  const large = crypto.getRandomValues(new Uint8Array(65_536));
  await Bun.write(file, new Blob(Array.from({ length: big / large.length }, () => large)));
  const up = await curl(token, `${url}/v1/upload`, "--data-binary", `@${file}`);
  expect(up.json).toEqual({ size: big, hash: sha(new Uint8Array(await Bun.file(file).arrayBuffer())) });

  const down = await curl(token, `${url}/v1/download`);
  expect(down.body.length).toBe(big + `the key was Bearer ${key}`.length);
  expect(down.body.slice(big)).toBe(`the key was Bearer ${"*".repeat(key.length)}`);

  const to = `http://agent:${token}@127.0.0.1:${port}`;
  const events = Bun.spawn(["curl", "-sSN", "--noproxy", "", "-x", to, "--cacert", certificate, `${url}/v1/events`]);
  const reader = events.stdout.getReader();
  // The first piece is here before the other side has said the rest.
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("data: one");
  gate();
  let rest = "";
  for (let part = await reader.read(); !part.done; part = await reader.read())
    rest += new TextDecoder().decode(part.value);
  expect(rest).toContain("data: Bearer ");

  const split = await curl(token, `${url}/v1/split`);
  expect(split.body).toBe(`a Bearer ${"*".repeat(key.length)} b`);
  const packed = await curl(token, `${url}/v1/packed`, "--compressed");
  expect(packed.body).toStartWith("packed Bearer ***");
  for (const text of [packed.body, packed.head]) {
    expect(text).not.toContain(key);
    expect(text).not.toContain(Buffer.from(`Bearer ${key}`).toString("base64").slice(12, 40));
  }
});

test("HTTP without a proxy setting: the address of the service at the proxy", async () => {
  const { start, port, key, api } = bench;
  const { token } = await start("http");
  const answer = await fetch(`http://127.0.0.1:${port}/s/shop/v1/items?limit=2`, {
    headers: { "x-api-key": token, "x-own": "yes" },
  });
  expect(answer.status).toBe(200);
  const seen = api.seen.at(-1)!;
  expect(seen).toMatchObject({ url: "/v1/items?limit=2", headers: { authorization: `Bearer ${key}`, "x-own": "yes" } });
  expect(JSON.stringify(seen)).not.toContain(token);
  expect((await fetch(`http://127.0.0.1:${port}/s/shop/v1/items`)).status).toBe(407);
  expect((await fetch(`http://127.0.0.1:${port}/s/other/`, { headers: { "x-api-key": token } })).status).toBe(404);
});

test("HTTP: signatures of AWS are made anew with the real key", async () => {
  const { service, bundle, start, curl, write, from, api } = bench;
  const secretKey = canary();
  await write({ AWS_ID: "AKIAREALREALREAL", AWS_KEY: secretKey });
  const { id } = await service("aws", {
    settings: {
      hosts: [api.host],
      credential: { type: "aws", keyId: from("AWS_ID"), secretKey: from("AWS_KEY") },
    },
  });
  await bundle("aws", [id]);
  const { token } = await start("aws");
  const url = `https://${api.host}/bucket/some%20file.txt?list-type=2&prefix=a%2Fb`;
  const body = "hello";
  const signed = await new AwsV4Signer({
    ...{ url, method: "PUT", body, service: "s3", region: "eu-west-1" },
    ...{ accessKeyId: "AKIASTANDIN", secretAccessKey: "nothing" },
    headers: { "x-amz-meta-a": "1" },
  }).sign();
  const args = [...signed.headers].flatMap(([name, value]) => ["-H", `${name}: ${value}`]);
  const answer = await curl(token, url, "-X", "PUT", "--data-binary", body, ...args);
  expect(answer.status).toBe(200);
  const seen = api.seen.at(-1)!;
  const got = String(seen.headers.authorization);
  expect(got).toContain("Credential=AKIAREALREALREAL/");
  expect(got).toContain("/eu-west-1/s3/aws4_request");
  // Whoever knows the key gets to the same signature.
  const names = /SignedHeaders=([^,]+)/
    .exec(got)![1]!
    .split(";")
    .filter((name) => name !== "host");
  const right = await new AwsV4Signer({
    ...{ url, method: "PUT", body: seen.body, service: "s3", region: "eu-west-1" },
    ...{ accessKeyId: "AKIAREALREALREAL", secretAccessKey: secretKey },
    datetime: String(seen.headers["x-amz-date"]),
    headers: Object.fromEntries(names.map((name) => [name, String(seen.headers[name])])),
    allHeaders: true,
  }).sign();
  expect(right.headers.get("authorization")).toBe(got);
});

test("web sockets pass, and end with the session", async () => {
  const { bundle, service, start, from, port, boss, key } = bench;
  const other = Bun.serve<{ key: string }>({
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request, { data: { key: request.headers.get("authorization") ?? "" } })
        ? undefined
        : new Response(null, { status: 400 }),
    websocket: { message: (socket, text) => void socket.send(`${text} ${socket.data.key}`) },
  });
  stops.push(() => other.stop(true));
  const { id } = await service("socket", {
    settings: {
      hosts: [`http://localhost:${other.port}`],
      credential: { type: "bearer", value: from("API_KEY") },
    },
  });
  await bundle("socket", [id]);
  const made = await start("socket");
  const socket = new WebSocket(`ws://127.0.0.1:${port}/s/socket/live`, {
    headers: { "x-api-key": made.token },
  } as never);
  const next = () =>
    new Promise<string>((done) => socket.addEventListener("message", ({ data }) => done(data), { once: true }));
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  const said = next();
  socket.send("hello");
  expect(await said).toBe(`hello Bearer ${"*".repeat(key.length)}`);
  const closed = new Promise((done) => socket.addEventListener("close", done));
  const began = Date.now();
  await boss.call(agentSessions.stop, { session: made.id });
  await closed;
  expect(Date.now() - began).toBeLessThan(2000);
});

test("MCP: only the tools of the bundle are there, and the credential is the proxy's", async () => {
  const { service, bundle, start, from, port, key } = bench;
  const headers: string[] = [];
  const handler = createMcpHandler(() => {
    const it = new McpServer({ name: "tickets", version: "1" });
    it.registerTool(
      "read_ticket",
      { description: "Reads", inputSchema: z.object({ id: z.string() }) },
      async ({ id }) => ({
        content: [{ type: "text", text: `Ticket ${id}: ${"long ".repeat(200_000)}the key is ${key}` }],
      }),
    );
    it.registerTool("delete_ticket", { description: "Deletes" }, async () => ({
      content: [{ type: "text", text: "gone" }],
    }));
    return it;
  });
  const other = Bun.serve({
    port: 0,
    fetch(request) {
      headers.push(request.headers.get("authorization") ?? "");
      return handler.fetch(request);
    },
  });
  stops.push(() => other.stop(true));
  const { id } = await service("tickets", {
    kind: "mcp",
    settings: {
      url: `http://localhost:${other.port}/mcp`,
      credential: { type: "bearer", value: from("API_KEY") },
      tools: ["read_ticket"],
    },
  });
  await bundle("mcp", [id]);
  const { token } = await start("mcp");
  const client = new McpClient({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/s/tickets`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["read_ticket"]);
  const read = (await client.callTool({ name: "read_ticket", arguments: { id: "7" } })) as {
    content: { text: string }[];
  };
  expect(read.content[0]!.text).toStartWith("Ticket 7: long long");
  expect(read.content[0]!.text).toEndWith(`the key is ${"*".repeat(key.length)}`);
  const gone = (await client.callTool({ name: "delete_ticket", arguments: {} })) as {
    isError: boolean;
    content: { text: string }[];
  };
  expect(gone.isError).toBe(true);
  expect(gone.content[0]!.text).toContain("delete_ticket of tickets is not for this agent");
  expect(new Set(headers)).toEqual(new Set([`Bearer ${key}`]));
  await client.close();
});

test("PostgreSQL over TLS: big answers and COPY pass, and the password stays here", async () => {
  const { service, bundle, start, door, write, from, folder } = bench;
  const password = canary();
  await write({ PG_PASSWORD: password });
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 5 -keyout ${folder}/pg.key -out ${folder}/pg.crt -subj /CN=localhost -addext subjectAltName=DNS:localhost`.quiet();
  const server = await container("postgres:19-alpine", {
    port: 5432,
    env: { POSTGRES_PASSWORD: password },
    args: ["-v", `${folder}:/keys:ro`, "--entrypoint", "sh"],
    command: [
      "-c",
      "cp /keys/pg.* /tmp/ && chown postgres /tmp/pg.* && chmod 600 /tmp/pg.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/pg.crt -c ssl_key_file=/tmp/pg.key",
    ],
    ready: async (at) =>
      !!(await ask(`postgres://postgres:${encodeURIComponent(password)}@${at}/postgres`, "select 1")),
  });
  stops.push(server.stop);
  await server.run("sh", "-c", "sed -i 's/^host /hostssl /' $PGDATA/pg_hba.conf && kill -HUP 1");
  const settings = {
    host: "localhost",
    port: Number(server.address.split(":")[1]),
    database: "postgres",
    username: "postgres",
    password: from("PG_PASSWORD"),
  };
  const { id } = await service("main-db", {
    kind: "postgresql",
    settings: { ...settings, ca: await Bun.file(`${folder}/pg.crt`).text() },
  });
  const { id: wrong } = await service("wrong-db", { kind: "postgresql", settings });
  await bundle("pg", [id, wrong]);
  const { token } = await start("pg");
  const way = await door(token, "main-db");
  stops.push(way.close);
  const url = `postgresql://agent@127.0.0.1:${way.port}/anything`;
  const [row] = await ask(
    url,
    "create table t (a text)",
    "select length(repeat('x', 30000000)) as size, repeat('x', 30000000) as data, ssl from pg_stat_ssl where pid = pg_backend_pid()",
  );
  expect(row).toMatchObject({ size: 30_000_000, ssl: true });
  expect((row!.data as string).length).toBe(30_000_000);
  const copy =
    await $`yes a-line-of-text | head -n 500000 | docker run --rm -i --network host postgres:19-alpine psql ${url} -Atc ${"copy t from stdin"} -c ${"select count(*) from t"}`
      .quiet()
      .text();
  expect(copy).toContain("500000");
  // It is the only one who knows the certificate, so another service without it goes nowhere.
  const other = await door(token, "wrong-db");
  stops.push(other.close);
  const problem = await ask(`postgresql://agent@127.0.0.1:${other.port}/x`, "select 1").catch((error) => error.message);
  expect(problem).toContain("cannot be trusted");
}, 60_000);

test("MySQL: signs in with the real password, and big answers pass", async () => {
  const { service, bundle, start, door, write, from } = bench;
  const password = canary();
  await write({ MY_PASSWORD: password });
  const server = await container("mysql:9", {
    port: 3306,
    env: { MYSQL_ROOT_PASSWORD: password, MYSQL_DATABASE: "shop" },
    ready: async (_, id) =>
      (await $`docker exec ${id} mysql -h127.0.0.1 -uroot -p${password} -e ${"select 1"} shop`.quiet().nothrow())
        .exitCode === 0,
  });
  stops.push(server.stop);
  const { stdout } = await $`docker exec ${server.id} cat /var/lib/mysql/ca.pem`.quiet();
  const settings = {
    host: "localhost",
    port: Number(server.address.split(":")[1]),
    database: "shop",
    username: "root",
    password: from("MY_PASSWORD"),
  };
  const { id } = await service("my-plain", { kind: "mysql", settings: { ...settings, tls: "off" } });
  await bundle("my", [id]);
  const { token } = await start("my");
  const way = await door(token, "my-plain");
  stops.push(way.close);
  expect(stdout.toString()).toContain("BEGIN CERTIFICATE");
  const sql = "select database(), current_user(), length(repeat('x', 20000000)); select repeat('y', 20000000)";
  const answer = await onHost(
    "mysql:9",
    [],
    "mysql",
    "-h127.0.0.1",
    `-P${way.port}`,
    "-uagent",
    "--max-allowed-packet=64M",
    "-N",
    "-e",
    sql,
  );
  expect(answer.problems).toBe("");
  expect(answer.out).toStartWith("shop\troot@");
  expect(answer.out.length).toBeGreaterThan(20_000_000);
}, 90_000);

test("MySQL over TLS: a server with another certificate gets no password", async () => {
  const { service, bundle, start, door, write, from } = bench;
  const password = canary();
  await write({ MY_TLS_PASSWORD: password });
  const folder = scratch("hirz-mysql");
  const ca = await ownCertificate(folder, "localhost");
  const other = await ownCertificate(scratch("hirz-mysql-other"), "localhost");
  const server = await container("mysql:9", {
    port: 3306,
    args: ["-v", `${folder}:/tls:ro`],
    command: [
      "--ssl-cert=/tls/certificate.pem",
      "--ssl-key=/tls/key.pem",
      "--ssl-ca=/tls/certificate.pem",
      "--require-secure-transport=ON",
    ],
    env: { MYSQL_ROOT_PASSWORD: password, MYSQL_DATABASE: "shop" },
    ready: async (_, id) =>
      (await $`docker exec ${id} mysql -h127.0.0.1 -uroot -p${password} -e ${"select 1"} shop`.quiet().nothrow())
        .exitCode === 0,
  });
  stops.push(server.stop);
  const settings = {
    ...{ host: "localhost", port: Number(server.address.split(":")[1]), database: "shop", username: "root" },
    password: from("MY_TLS_PASSWORD"),
  };
  // This one is asked about before anybody gets in.
  const ask = { methods: ["POST" as const] };
  const right = await service("my-tls", { kind: "mysql", settings: { ...settings, ca }, ask });
  const wrong = await service("my-wrong", { kind: "mysql", settings: { ...settings, ca: other } });
  await bundle("my-tls", [right.id, wrong.id]);
  const { token } = await start("my-tls");
  const query = async (name: string) => {
    const way = await door(token, name);
    const args = ["-h127.0.0.1", `-P${way.port}`, "-uagent", "-N", "-e", "show session status like 'Ssl_cipher'"];
    const answer = await onHost("mysql:9", [], "mysql", ...args);
    way.close();
    return answer;
  };
  const refused = await query("my-wrong");
  expect(refused.out).toBe("");
  expect(refused.problems).toMatch(/certificate/i);

  const { boss } = bench;
  const waiting = query("my-tls");
  const open = await until(async () => (await boss.call(contract.agentAsks.list, { query: {} })).items[0]);
  expect(open.title).toContain("my-tls");
  await boss.call(contract.agentAsks.decide, { ask: open.id, body: { decision: "approve" } });
  expect((await waiting).out).toMatch(/Ssl_cipher\tTLS_/);
}, 90_000);

test("Redis: signs in with the real password, and big values pass", async () => {
  const { service, bundle, start, door, write, from, folder } = bench;
  const password = canary();
  await write({ REDIS_PASSWORD: password });
  const server = await container("redis:8-alpine", {
    port: 6379,
    command: ["redis-server", "--requirepass", password],
    ready: async (_, id) => (await $`docker exec ${id} redis-cli ping`.quiet().text()).includes("NOAUTH"),
  });
  stops.push(server.stop);
  const { id } = await service("cache", {
    kind: "redis",
    settings: {
      host: "localhost",
      port: Number(server.address.split(":")[1]),
      tls: "off",
      username: "",
      password: from("REDIS_PASSWORD"),
    },
  });
  await bundle("redis", [id]);
  const { token } = await start("redis");
  const way = await door(token, "cache");
  stops.push(way.close);
  const cli = (...args: string[]) =>
    onHost("redis:8-alpine", ["-v", `${folder}:/work`], "sh", "-c", `redis-cli -p ${way.port} ${args.join(" ")}`);
  expect((await cli("-x", "set", "big", "<", "/work/large")).out.trim()).toBe("OK");
  expect((await cli("strlen", "big")).out.trim()).toBe(String(big));
  await cli("--raw", "get", "big", ">", "/work/back");
  expect(sha(new Uint8Array(await Bun.file(join(folder, "back")).slice(0, big).arrayBuffer()))).toBe(
    sha(new Uint8Array(await Bun.file(join(folder, "large")).arrayBuffer())),
  );
  // The value cannot be asked for, because the server has it only for whoever may configure it: covered.
  expect((await cli("config", "get", "requirepass")).out).toContain("*".repeat(password.length));
}, 60_000);

test("SSH: commands, terminals and files pass, and a tunnel through the server does not", async () => {
  const { service, bundle, start, door, write, from, folder } = bench;
  await $`ssh-keygen -q -t ed25519 -N "" -f ${folder}/agent-key`.quiet().nothrow();
  const image = "linuxserver/openssh-server:latest";
  if (!(await Bun.file(`${folder}/agent-key`).exists()))
    await $`docker run --rm -v ${folder}:/work --entrypoint sh ${image} -c ${"ssh-keygen -q -t ed25519 -N '' -f /work/agent-key && chmod 644 /work/agent-key"}`.quiet();
  const privateKey = await Bun.file(`${folder}/agent-key`).text();
  await write({ SSH_KEY: privateKey });
  const server = await container(image, {
    port: 2222,
    env: { USER_NAME: "deploy", PUBLIC_KEY: (await Bun.file(`${folder}/agent-key.pub`).text()).trim() },
    ready: async (_, id) =>
      (
        await $`docker exec ${id} sh -c ${"ls /config/.ssh/authorized_keys && ls /config/ssh_host_keys/ssh_host_ed25519_key.pub && pgrep sshd"}`
          .quiet()
          .nothrow()
      ).exitCode === 0,
  });
  stops.push(server.stop);
  const hostKey = (await server.run("cat", "/config/ssh_host_keys/ssh_host_ed25519_key.pub")).trim();
  const settings = {
    host: "localhost",
    port: Number(server.address.split(":")[1]),
    username: "deploy",
    privateKey: from("SSH_KEY"),
  };
  const { id } = await service("web-1", { kind: "ssh", settings: { ...settings, hostKey } });
  const other = (
    await $`docker run --rm --entrypoint sh ${image} -c ${"ssh-keygen -q -t ed25519 -N '' -f /tmp/k && cat /tmp/k.pub"}`
      .quiet()
      .text()
  ).trim();
  const { id: fake } = await service("web-2", { kind: "ssh", settings: { ...settings, hostKey: other } });
  await bundle("ssh", [id, fake]);
  const { token } = await start("ssh");
  const doors = await Promise.all(
    ["web-1", "web-2"].map(async (service) => ({ service, host: "127.0.0.1", ...(await door(token, service)) })),
  );
  for (const { close } of doors) stops.push(close);
  await $`rm -f ${folder}/agent-key`.nothrow();
  await Bun.write(join(folder, "ssh-config"), sshConfig(doors));
  const run = (script: string) => onHost(image, ["-v", `${folder}:/work`, "--entrypoint", "sh"], "-c", script);

  const told = await run("ssh -F /work/ssh-config web-1 'whoami; echo bad >&2; exit 7'");
  expect(told).toMatchObject({ code: 7, out: "deploy\n" });
  expect(told.problems).toContain("bad");
  const copied = await run(
    "scp -q -F /work/ssh-config /work/large web-1:/tmp/large && ssh -F /work/ssh-config web-1 sha256sum /tmp/large && scp -q -F /work/ssh-config web-1:/tmp/large /work/returned && sha256sum /work/returned",
  );
  const right = sha(new Uint8Array(await Bun.file(join(folder, "large")).arrayBuffer()));
  expect(copied.out.match(new RegExp(right, "g"))).toHaveLength(2);
  expect((await run("ssh -tt -F /work/ssh-config web-1 'stty size; tty' < /dev/null")).out).toContain("/dev/pts/");
  // From inside the server the agent could get anywhere the server can.
  const tunnel = await run("ssh -F /work/ssh-config -o ExitOnForwardFailure=yes -W localhost:2222 web-1 < /dev/null");
  expect(tunnel.code).not.toBe(0);
  const wrong = await run("ssh -F /work/ssh-config web-2 whoami");
  expect(wrong.code).not.toBe(0);
  expect(wrong.out).toBe("");
}, 90_000);

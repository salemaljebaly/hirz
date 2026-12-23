import type { Stage, There } from "../support/sync-story";

/** Real servers in containers. They stay up between runs, because some need a minute to start. */
export const docker = async (...args: string[]) => {
  const run = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, bad] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  if (await run.exited) throw new Error(`docker ${args[0]}: ${bad.slice(0, 500)}`);
  return out + bad;
};
/** Starts a container unless it runs already, and waits until it answers. */
export async function container(
  name: string,
  options: string[],
  image: string,
  command: string[],
  ready: () => Promise<unknown>,
) {
  const full = `hirz-test-${name}`;
  const running = await docker("ps", "--filter", `name=^${full}$`, "--format", "{{.Names}}");
  if (!running.trim()) {
    await docker("rm", "-fv", full).catch(() => undefined);
    await docker("run", "-d", "--name", full, ...options, image, ...command);
  }
  for (let i = 0; ; i++)
    try {
      return await ready();
    } catch (error) {
      if (i === 240) throw error;
      await Bun.sleep(500);
    }
}
const logsOf = (name: string) => docker("logs", `hirz-test-${name}`);
const database = { host: "172.17.0.1", port: "54329", user: "postgres", password: "postgres" };
const newDatabase = (name: string) =>
  docker("exec", "hirz-pg", "createdb", "-U", "postgres", name).catch((error) => {
    if (!/already exists/.test(String(error))) throw error;
  });

/** Our own way to ask a server, so that the code under test is not its own witness. */
export const caller =
  (base: string, headers: Record<string, string> = {}) =>
  async <T = any>(method: string, path: string, body?: unknown, more: Record<string, string> = {}): Promise<T> => {
    const plain = body instanceof FormData || typeof body === "string" || body instanceof URLSearchParams;
    const response = await fetch(base + path, {
      method,
      headers: { ...(body && !plain ? { "content-type": "application/json" } : {}), ...headers, ...more },
      ...(body !== undefined && { body: plain ? (body as string) : JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
    try {
      return JSON.parse(text);
    } catch {
      return text as T;
    }
  };
/** Requests go to the server itself, past the switch for trouble. */
export const passing = (port: number): Stage["routes"] => ({ [`127.0.0.1:${port}`]: (request) => fetch(request) });
const password = "correct-horse-battery-1";

/** A server for tests with everything allowed to this token. */
export async function vaultServer() {
  const [port, token] = [18_200, "root"];
  const api = caller(`http://127.0.0.1:${port}/v1`, { "x-vault-token": token });
  await container(
    "vault",
    ["-p", `127.0.0.1:${port}:8200`, "-e", "SKIP_SETCAP=1"],
    "hashicorp/vault:latest",
    ["server", "-dev", `-dev-root-token-id=${token}`, "-dev-listen-address=0.0.0.0:8200"],
    () => api("GET", "/sys/health"),
  );
  return {
    api,
    port,
    connection: ["hashicorp-vault", { url: `http://127.0.0.1:${port}`, token }] as Stage["connection"],
  };
}
async function vault(): Promise<Stage> {
  const { api, port, connection } = await vaultServer();
  const path = `/secret/data/shop/${crypto.randomUUID()}`;
  const read = async (): Promise<Record<string, string>> => (await api("GET", path)).data.data;
  const write = (data: object) => api("POST", path, { data });
  await write({ SOMEBODY_ELSES: "theirs" });
  return {
    connection,
    target: { path: path.replace("/secret/data/", "") },
    routes: passing(port),
    there: {
      get values() {
        return read();
      },
      set: async (key, value) => write({ ...(await read()), [key]: value }),
      delete: async (key) => write({ ...(await read()), [key]: undefined }),
    },
  };
}

/** A stand-in for AWS that others wrote and that many tests rely on. */
export async function motoServer(kind: "secretsmanager" | "ssm") {
  const port = 15_000;
  const base = `http://127.0.0.1:${port}`;
  await container("moto", ["-p", `127.0.0.1:${port}:5000`], "motoserver/moto:latest", [], () => fetch(base));
  const region = `eu-test-${kind === "ssm" ? 1 : 2}`.replace("test", "west");
  const call = (action: string, body: object) =>
    caller(base, {
      "content-type": "application/x-amz-json-1.1",
      "x-amz-target": `${kind === "ssm" ? "AmazonSSM" : "secretsmanager"}.${action}`,
      authorization: `AWS4-HMAC-SHA256 Credential=test/20260101/${region}/${kind}/aws4_request, SignedHeaders=host, Signature=x`,
    })("POST", "/", body);
  const connection: Stage["connection"] = [
    "aws",
    { accessKeyId: "test", secretAccessKey: "test", region, endpoint: base },
  ];
  return { call, port, connection };
}
async function moto(kind: "secretsmanager" | "ssm"): Promise<Stage> {
  const { call, port, connection } = await motoServer(kind);
  const root = `/shop-${crypto.randomUUID().slice(0, 8)}`;
  const parameters: There = {
    get values() {
      return call("GetParametersByPath", { Path: root, WithDecryption: true }).then(({ Parameters }) =>
        Object.fromEntries(
          Parameters.map((one: { Name: string; Value: string }) => [one.Name.slice(root.length + 1), one.Value]),
        ),
      );
    },
    set: (key, Value) => call("PutParameter", { Name: `${root}/${key}`, Value, Type: "SecureString", Overwrite: true }),
    delete: (key) => call("DeleteParameter", { Name: `${root}/${key}` }),
  };
  const one = `shop-${crypto.randomUUID()}`;
  const read = async (): Promise<Record<string, string>> =>
    JSON.parse((await call("GetSecretValue", { SecretId: one })).SecretString);
  const write = (values: object) => call("PutSecretValue", { SecretId: one, SecretString: JSON.stringify(values) });
  const secret: There = {
    get values() {
      return read();
    },
    set: async (key, value) => write({ ...(await read()), [key]: value }),
    delete: async (key) => write({ ...(await read()), [key]: undefined }),
  };
  if (kind === "ssm") await parameters.set("SOMEBODY_ELSES", "theirs");
  else await call("CreateSecret", { Name: one, SecretString: JSON.stringify({ SOMEBODY_ELSES: "theirs" }) });
  return {
    connection,
    target: kind === "ssm" ? { path: root } : { secret: one },
    routes: passing(port),
    isWrite: ({ headers }) => /\.(Put|Create|Delete|Restore)/.test(headers.get("x-amz-target") ?? ""),
    there: kind === "ssm" ? parameters : secret,
  };
}

/** A project of its own on a real server, and an identity that may do everything in it. */
export async function infisicalServer() {
  const port = 18_080;
  const base = `http://127.0.0.1:${port}`;
  await container("infisical-redis", ["-p", "16379:6379"], "redis:8-alpine", [], async () => undefined);
  await newDatabase("infisical_test");
  await container(
    "infisical",
    [
      ...["-p", `127.0.0.1:${port}:8080`, "-e", "NODE_ENV=production", "-e", "TELEMETRY_ENABLED=false"],
      ...["-e", `ENCRYPTION_KEY=${"0".repeat(32)}`, "-e", `AUTH_SECRET=${btoa("0".repeat(32))}`],
      ...["-e", `REDIS_URL=redis://${database.host}:16379`, "-e", `SITE_URL=${base}`],
      ...[
        "-e",
        `DB_CONNECTION_URI=postgres://${database.user}:${database.password}@${database.host}:${database.port}/infisical_test`,
      ],
    ],
    "infisical/infisical:latest",
    [],
    () => caller(base)("GET", "/api/status"),
  );
  const file = Bun.file("/tmp/hirz-test-infisical.json");
  if (!(await file.exists())) {
    const first = await caller(base)("POST", "/api/v1/admin/bootstrap", {
      email: "ada@example.com",
      password,
      organization: "Acme",
    });
    await Bun.write(file, JSON.stringify({ token: first.identity.credentials.token, org: first.organization.id }));
  }
  const { token, org } = await file.json();
  const api = caller(`${base}/api`, { authorization: `Bearer ${token}` });
  const name = `Shop ${crypto.randomUUID().slice(0, 8)}`;
  const { project } = await api("POST", "/v2/workspace", { projectName: name, type: "secret-manager" });
  const { identity } = await api("POST", "/v1/identities", { name, organizationId: org, role: "no-access" });
  const auth = `/v1/auth/universal-auth/identities/${identity.id}`;
  const { identityUniversalAuth } = await api("POST", auth, {});
  const { clientSecret } = await api("POST", `${auth}/client-secrets`, {});
  await api("POST", `/v2/workspace/${project.id}/identity-memberships/${identity.id}`, { role: "admin" });
  return {
    ...{ api, port, project, org },
    connection: [
      "infisical",
      { url: base, clientId: identityUniversalAuth.clientId, clientSecret },
    ] as Stage["connection"],
  };
}
async function infisical(): Promise<Stage> {
  const { api, port, project, connection } = await infisicalServer();
  const where = { workspaceId: project.id, environment: "prod", secretPath: "/" };
  const there: There = {
    get values() {
      return api("GET", `/v3/secrets/raw?${new URLSearchParams({ ...where, viewSecretValue: "true" })}`).then(
        ({ secrets }) =>
          Object.fromEntries(
            secrets.map((one: { secretKey: string; secretValue: string }) => [one.secretKey, one.secretValue]),
          ),
      );
    },
    set: async (key, secretValue) => {
      const known = key in (await there.values);
      return api(known ? "PATCH" : "POST", `/v3/secrets/raw/${key}`, { ...where, secretValue });
    },
    delete: (key) => api("DELETE", `/v3/secrets/raw/${key}`, where),
  };
  await there.set("SOMEBODY_ELSES", "theirs");
  return {
    connection,
    target: { project: project.id },
    routes: passing(port),
    isWrite: ({ method, url }) => method !== "GET" && !url.includes("login"),
    there,
  };
}

async function portainer(): Promise<Stage> {
  const port = 19_000;
  const base = `http://127.0.0.1:${port}/api`;
  await container(
    "portainer",
    ["-p", `127.0.0.1:${port}:9000`, "-v", "/var/run/docker.sock:/var/run/docker.sock"],
    "portainer/portainer-ce:latest",
    ["--no-setup-token"],
    () => caller(base)("GET", "/status"),
  );
  const admin = { Username: "admin", Password: password };
  await caller(base)("POST", "/users/admin/init", admin).catch(() => undefined);
  const { jwt } = await caller(base)("POST", "/auth", admin);
  const api = caller(base, { authorization: `Bearer ${jwt}` });
  let [endpoint] = await api("GET", "/endpoints");
  if (!endpoint) {
    const form = new FormData();
    form.set("Name", "local");
    form.set("EndpointCreationType", "1");
    endpoint = await api("POST", "/endpoints", form);
  }
  const { rawAPIKey } = await api("POST", "/users/1/tokens", { password, description: crypto.randomUUID() });
  const at = `?endpointId=${endpoint.Id}`;
  for (const old of await api("GET", "/stacks")) await api("DELETE", `/stacks/${old.Id}${at}`);
  const stackFileContent = [
    "services:",
    "  web:",
    "    image: redis:8-alpine",
    "    environment:",
    "      KEY: $" + "{API_KEY:-none}",
  ].join("\n");
  const { Id } = await api("POST", `/stacks/create/standalone/string${at}`, {
    name: "hirz-test-stack",
    stackFileContent,
    env: [{ name: "SOMEBODY_ELSES", value: "theirs" }],
  });
  type Pair = { name: string; value: string };
  const read = async (): Promise<Pair[]> => {
    const now = await api("GET", `/stacks/${Id}`);
    if (now.Status !== 3) return now.Env ?? [];
    await Bun.sleep(300);
    return read();
  };
  const write = (env: Pair[]) => api("PUT", `/stacks/${Id}${at}`, { env, stackFileContent });
  return {
    connection: ["portainer", { url: `http://127.0.0.1:${port}`, apiKey: rawAPIKey }],
    target: { stack: String(Id) },
    routes: passing(port),
    there: {
      get values() {
        return read().then((env) => Object.fromEntries(env.map(({ name, value }) => [name, value])));
      },
      set: async (name, value) => write([...(await read()).filter((one) => one.name !== name), { name, value }]),
      delete: async (name) => write((await read()).filter((one) => one.name !== name)),
    },
  };
}

async function rundeck(): Promise<Stage> {
  const port = 14_440;
  const base = `http://127.0.0.1:${port}`;
  await container(
    "rundeck",
    ["-p", `127.0.0.1:${port}:4440`, "-e", `RUNDECK_GRAILS_URL=${base}`],
    "rundeck/rundeck:5.17.0",
    [],
    // Its page for signing in is there some seconds before its API, which says 503 until then.
    async () => {
      const { status } = await fetch(`${base}/api/41/system/info`);
      if (status !== 403) throw new Error(`Rundeck is not ready: ${status}`);
    },
  );
  const first = await fetch(`${base}/user/login`);
  const cookie = first.headers.getSetCookie()[0]!.split(";")[0]!;
  const signIn = await fetch(`${base}/j_security_check`, {
    method: "POST",
    headers: { cookie },
    body: new URLSearchParams({ j_username: "admin", j_password: "admin" }),
    redirect: "manual",
  });
  const session = signIn.headers.getSetCookie()[0]?.split(";")[0] ?? cookie;
  const { token } = await caller(base, { cookie: session, accept: "application/json" })(
    "POST",
    "/api/41/tokens/admin",
    { user: "admin", roles: "*", duration: "1d" },
  );
  const api = caller(`${base}/api/41`, { "x-rundeck-auth-token": token, accept: "application/json" });
  const path = `project/shop-${crypto.randomUUID().slice(0, 8)}`;
  const at = (key: string) => `/storage/keys/${path}/${key}`;
  const kind = { "content-type": "application/x-rundeck-data-password" };
  const there: There = {
    get values() {
      return api("GET", `/storage/keys/${path}`).then(({ resources }) =>
        Object.fromEntries(resources.map(({ name }: { name: string }) => [name, "hidden"])),
      );
    },
    // The time of change has whole seconds.
    set: async (key, value) => {
      await Bun.sleep(1100);
      const known = key in (await there.values);
      return api(known ? "PUT" : "POST", at(key), value, kind);
    },
    delete: (key) => api("DELETE", at(key)),
  };
  await api("POST", at("SOMEBODY_ELSES"), "theirs", kind);
  return {
    connection: ["rundeck", { url: base, token }],
    target: { path },
    routes: passing(port),
    there,
    blind: true,
  };
}

async function zabbix(): Promise<Stage> {
  const port = 18_081;
  const base = `http://127.0.0.1:${port}`;
  await newDatabase("zabbix_test");
  const login = [
    ...["-e", `DB_SERVER_HOST=${database.host}`, "-e", `DB_SERVER_PORT=${database.port}`],
    ...["-e", `POSTGRES_USER=${database.user}`, "-e", `POSTGRES_PASSWORD=${database.password}`],
    ...["-e", "POSTGRES_DB=zabbix_test"],
  ];
  await container(
    "zabbix-server",
    [...login, "-e", "ZBX_ALLOWUNSUPPORTEDDBVERSIONS=1"],
    "zabbix/zabbix-server-pgsql:alpine-latest",
    [],
    async () => {
      if (!/server #0 started/.test(await logsOf("zabbix-server"))) throw new Error("not yet");
    },
  );
  const call = async <T = any>(method: string, params: unknown, token?: string): Promise<T> => {
    const answer = await caller(base)(
      "POST",
      "/api_jsonrpc.php",
      JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      { "content-type": "application/json-rpc", ...(token && { authorization: `Bearer ${token}` }) },
    );
    if (answer.error) throw new Error(JSON.stringify(answer.error));
    return answer.result;
  };
  await container(
    "zabbix-web",
    ["-p", `127.0.0.1:${port}:8080`, ...login],
    "zabbix/zabbix-web-nginx-pgsql:alpine-latest",
    [],
    () => call("apiinfo.version", {}),
  );
  const session = await call<string>("user.login", { username: "Admin", password: "zabbix" });
  const { tokenids } = await call("token.create", { name: crypto.randomUUID(), userid: "1" }, session);
  const [{ token }] = await call("token.generate", tokenids, session);
  const { hostids } = await call(
    "host.create",
    { host: `shop-${crypto.randomUUID()}`, groups: [{ groupid: "2" }] },
    session,
  );
  type Macro = { hostmacroid: string; macro: string; value: string };
  const read = () => call<Macro[]>("usermacro.get", { hostids, output: "extend" }, session);
  const idOf = async (key: string) => (await read()).find(({ macro }) => macro === `{$${key}}`)?.hostmacroid;
  const there: There = {
    get values() {
      return read().then((all) => Object.fromEntries(all.map(({ macro, value }) => [macro.slice(2, -1), value])));
    },
    set: async (key, value) => {
      const hostmacroid = await idOf(key);
      return hostmacroid
        ? call("usermacro.update", { hostmacroid, value }, session)
        : call("usermacro.create", { hostid: hostids[0], macro: `{$${key}}`, value }, session);
    },
    delete: async (key) => call("usermacro.delete", [await idOf(key)], session),
  };
  await there.set("SOMEBODY_ELSES", "theirs");
  return {
    connection: ["zabbix", { url: base, token }],
    target: { host: hostids[0], hidden: false },
    routes: passing(port),
    isWrite: (_, body) => /usermacro\.(create|update|delete)/.test(body),
    there,
  };
}

export const servers = {
  "hashicorp-vault": vault,
  "aws-secrets-manager": () => moto("secretsmanager"),
  "aws-parameter-store": () => moto("ssm"),
  infisical,
  portainer,
  rundeck,
  zabbix,
};

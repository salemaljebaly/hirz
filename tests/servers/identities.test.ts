import { expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { dynamicKinds } from "@hirz/contracts";
import { aws, newName, newPassword } from "@hirz/providers";
import { issuer, prepared, service } from "@hirz/providers/services";
import { $ } from "bun";
import { container as throwaway } from "../support/container";
import { cluster, directory, keycloak } from "../support/emulators";
import { answers } from "../support/services/stand-in";
import { container, docker } from "./containers";
import { connect, env, host, password, port, quietly, real, refused, running, type Story, tell } from "./story";

const accounts = ["app_a", "app_b"];
const bearer = (token = "", more: object = {}): RequestInit => ({
  ...more,
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
});
const good = async (url: string, init?: RequestInit & { tls?: object }) => {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 200)}`);
  return text;
};
const region = "eu-west-1";
// Without a star: the stand-in writes one differently before it looks at the signature.
const oneBucket = JSON.stringify({
  Version: "2012-10-17",
  Statement: [{ Effect: "Allow", Action: "s3:ListBucket", Resource: "arn:aws:s3:::shop" }],
});
/** As somebody with these keys, and not through the code that is on trial. */
const awsAs = (
  { accessKeyId = "", secretAccessKey = "", sessionToken }: Record<string, string>,
  service: string,
  endpoint: string,
) => aws({ keys: async () => ({ accessKeyId, secretAccessKey, sessionToken }), region, service, endpoint });

let stops: (() => Promise<unknown>)[] = [];
const stop = async () => {
  await Promise.all(stops.map((one) => one()));
  stops = [];
};
const people = "ou=users,dc=example,dc=org";
let keycloakUrl = "";

/** A Linux machine whose `boss` may do everything. */
async function linux() {
  const settings = await running(
    "ssh",
    "ssh",
    [
      ...port(32222, 2222),
      ...env({ USER_NAME: "boss", USER_PASSWORD: password, PASSWORD_ACCESS: "true", SUDO_ACCESS: "false" }),
    ],
    "linuxserver/openssh-server:latest",
    [],
    { host, port: 32222, user: "boss", password },
  );
  const inside = (script: string) => docker("exec", "hirz-test-ssh", "sh", "-c", script);
  await inside("echo 'boss ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/boss && chmod 440 /etc/sudoers.d/boss");
  return { settings, inside };
}

const stories: Record<string, Story> = {
  ldap: {
    connection: "ldap",
    async start() {
      const server = await directory();
      stops.push(server.stop);
      const { url, bindDn, bindPassword } = server.settings;
      return { url, bindDn, password: bindPassword };
    },
    stop,
    target: { base: people, groups: ["cn=platform,ou=groups,dc=example,dc=org"] },
    may: async ({ dn, password }, settings) => connect("ldap", settings).signIn(dn, password),
    mayNot: async ({ dn, password }, settings) =>
      connect("ldap", { ...settings, bindDn: dn, password }).as((client: any) => client.del(`uid=sami,${people}`)),
    rotation: {
      kind: "ldap-password",
      settings: { type: "openldap", accounts: [`uid=sami,${people}`, `uid=lina,${people}`] },
    },
  },
  kubernetes: {
    connection: "kubernetes",
    async start() {
      const made = await cluster();
      stops.push(made.stop);
      await made.kubectl("create", "namespace", "shop");
      await made.kubectl("create", "serviceaccount", "boss", "-n", "default");
      await made.kubectl(
        "create",
        "clusterrolebinding",
        "boss",
        "--clusterrole=cluster-admin",
        "--serviceaccount=default:boss",
      );
      const token = (await made.kubectl("create", "token", "boss", "-n", "default")).trim();
      return { url: made.host, ca: made.ca, token };
    },
    stop,
    wrong: { token: "nobody" },
    target: { namespace: "shop", role: "ClusterRole/view" },
    may: ({ token }, { url, ca }) =>
      good(`${url}/api/v1/namespaces/shop/configmaps`, { ...bearer(token), tls: { ca } }),
    mayNot: ({ token }, { url, ca }) =>
      good(`${url}/api/v1/namespaces/default/configmaps`, { ...bearer(token), tls: { ca } }),
  },
  "aws-iam": {
    connection: "aws",
    async start() {
      // After the first requests it looks at who asks, and at what they may do.
      const server = await throwaway("motoserver/moto:latest", { port: 5000 });
      stops.push(server.stop);
      await good(`${server.url}/moto-api/reset-auth`, { method: "POST", body: "3" });
      const boss = awsAs({ accessKeyId: "x", secretAccessKey: "x" }, "iam", server.url);
      const version = "2010-05-08";
      await boss.form("CreateUser", version, { UserName: "boss" });
      const all = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "*", Resource: "*" }] };
      await boss.form("PutUserPolicy", version, {
        UserName: "boss",
        PolicyName: "all",
        PolicyDocument: JSON.stringify(all),
      });
      const xml = await boss.form("CreateAccessKey", version, { UserName: "boss" });
      const field = (name: string) => new RegExp(`<${name}>([^<]+)<`).exec(xml)![1]!;
      const own = { accessKeyId: field("AccessKeyId"), secretAccessKey: field("SecretAccessKey") };
      const settings = { ...own, region, endpoint: server.url };
      const mine = awsAs(own, "iam", server.url);
      await mine.form("CreateUser", version, { UserName: "shop" });
      await mine.form("PutUserPolicy", version, {
        UserName: "shop",
        PolicyName: "who",
        PolicyDocument: oneBucket,
      });
      return settings;
    },
    stop,
    wrong: { accessKeyId: "AKIANOBODY", secretAccessKey: "nothing" },
    target: { policy: oneBucket },
    may: (fields, { endpoint }) => awsAs(fields, "sts", endpoint).form("GetCallerIdentity", "2011-06-15", {}),
    mayNot: (fields, { endpoint }) => awsAs(fields, "iam", endpoint).form("ListUsers", "2010-05-08", {}),
    rotation: { kind: "aws-iam-user-secret", settings: { user: "shop" } },
  },
  litellm: {
    connection: "litellm",
    async start() {
      const key = "sk-master-key-1";
      await quietly(docker("exec", "hirz-pg", "createdb", "-U", "postgres", "litellm_test"));
      const url = `http://${host}:34000`;
      await container(
        "litellm",
        [
          ...port(34000, 4000),
          ...env({
            LITELLM_MASTER_KEY: key,
            DATABASE_URL: "postgresql://postgres:postgres@172.17.0.1:54329/litellm_test",
            LITELLM_MODE: "PRODUCTION",
          }),
        ],
        "litellm/litellm:latest",
        ["--port", "4000"],
        () => good(`${url}/key/list?size=1`, bearer(key)),
      );
      return { url, key };
    },
    wrong: { key: "sk-nobody" },
    may: ({ apiKey }, { url }) => good(`${url}/models`, bearer(apiKey)),
    rotation: { kind: "litellm-api-key", settings: { models: ["gpt-shop"], budget: 5 } },
  },
  "unix-linux-local-account": {
    connection: "ssh",
    async start() {
      const { settings, inside } = await linux();
      for (const name of accounts)
        await quietly(inside(`adduser -D ${name} && echo ${name}:Old-password-1 | chpasswd`));
      return settings;
    },
    may: async () => undefined,
    rotation: { kind: "unix-linux-local-account", settings: { accounts, sudo: true } },
  },
  oauth2: {
    connection: "oauth2",
    async start() {
      const server = await keycloak();
      stops.push(server.stop);
      keycloakUrl = `${server.realm}/protocol/openid-connect`;
      await server.admin("POST", "/company/clients", {
        clientId: "shop",
        secret: "shop:secret +1",
        serviceAccountsEnabled: true,
        standardFlowEnabled: false,
        // Only whom a token is for may ask about it.
        protocolMappers: [
          {
            name: "own",
            protocol: "openid-connect",
            protocolMapper: "oidc-audience-mapper",
            config: { "included.client.audience": "shop", "access.token.claim": "true" },
          },
        ],
      });
      return {
        tokenUrl: `${keycloakUrl}/token`,
        revocationUrl: `${keycloakUrl}/revoke`,
        sends: "header",
        clientId: "shop",
        clientSecret: "shop:secret +1",
      };
    },
    stop,
    wrong: { clientSecret: "wrong" },
    target: { scopes: ["email"] },
    async may({ accessToken = "" }) {
      const login = { username: "shop", password: encodeURIComponent("shop:secret +1") };
      const body = new URLSearchParams({ token: accessToken });
      const answer = await fetch(`${keycloakUrl}/token/introspect`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${login.username}:${login.password}`)}` },
        body,
      });
      const { active, scope } = (await answer.json()) as { active: boolean; scope?: string };
      if (!active) throw new Error("It is over.");
      expect(scope).toContain("email");
    },
  },
};
for (const [name, story] of Object.entries(stories)) tell(name, story);

// This server does not run as root, so it lets in only the account that it runs as.
real("ssh", async () => {
  const { inside } = await linux();
  for (const type of ["ed25519", "rsa", "ecdsa"]) {
    await inside(`rm -f /tmp/ca*; ssh-keygen -q -t ${type} -N '' -f /tmp/ca`);
    const wants = { users: ["boss"], networks: ["127.0.0.0/8", "::1/128"], key: await inside("cat /tmp/ca") };
    const target = dynamicKinds.ssh.settings.parse(wants);
    const { publicKey } = prepared("ssh", target)!;
    await inside(`id app_a || adduser -D app_a; echo app_a:${password} | chpasswd
      echo '${publicKey}' > /config/ca.pub
      grep -q ca.pub /config/sshd/sshd_config || echo 'TrustedUserCAKeys /config/ca.pub' >> /config/sshd/sshd_config
      kill -HUP $(cat /config/sshd.pid)`);
    await Bun.sleep(500);
    const until = new Date(Date.now() + 4000);
    const { fields } = await issuer("ssh", undefined, target).issue({ name: "hirz-one", password: "", until });
    await inside(`rm -f /tmp/key*; umask 77; cat > /tmp/key <<'KEY'\n${fields.privateKey!.trim()}\nKEY
echo '${fields.certificate}' > /tmp/key-cert.pub`);
    const signIn = (user: string) =>
      inside(`ssh -p 2222 -i /tmp/key -o BatchMode=yes -o StrictHostKeyChecking=no ${user}@127.0.0.1 id -un`);
    expect(await signIn("boss")).toContain("boss");
    expect((await refused(() => signIn("app_a"))).message).toContain("Permission denied");
    expect(await inside("ssh-keygen -L -f /tmp/key-cert.pub")).toContain("source-address 127.0.0.0/8,::1/128");
    await Bun.sleep(until.getTime() - Date.now() + 1100);
    expect((await refused(() => signIn("boss"))).message).toContain("Permission denied");
  }
});

/** Neon's own API is a stand-in here, and its databases are PostgreSQL that only speaks TLS. */
real("neon", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hirz-neon-"));
  const name = "ep-shop.eu.aws.neon.tech";
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=${name} -addext subjectAltName=DNS:${name} -keyout key.pem -out cert.pem`
    .cwd(folder)
    .quiet();
  const secured = "-c ssl=on -c ssl_cert_file=/tmp/cert.pem -c ssl_key_file=/tmp/key.pem";
  const start = `cp /own/*.pem /tmp && chown postgres /tmp/*.pem && chmod 600 /tmp/key.pem && exec docker-entrypoint.sh postgres ${secured}`;
  const server = await throwaway("postgres:19", {
    port: 5432,
    env: { POSTGRES_PASSWORD: password, POSTGRES_DB: "neondb" },
    args: ["-v", `${folder}:/own:ro`],
    command: ["bash", "-c", start],
    ready: async (_, id) => (await $`docker exec ${id} pg_isready -h 127.0.0.1`.quiet().nothrow()).exitCode === 0,
  });
  const trusted = getCACertificates("default");
  setDefaultCACertificates([...trusted, readFileSync(join(folder, "cert.pem"), "utf8")]);
  let branches = [{ id: "br-main", name: "main", default: true }];
  const at = "/api/v2/projects/shop";
  let asleep = 2;
  const api = answers(
    {
      "GET /api/v2/users/me": () => ({ login: "ada" }),
      [`GET ${at}/branches`]: () => ({ branches }),
      [`POST ${at}/branches`]: ({ body }) => {
        if (asleep-- > 0) return Response.json({ message: "project already has running operations" }, { status: 423 });
        const branch = { id: `br-${body.branch.name}`, name: body.branch.name, default: false };
        branches.push(branch);
        return { branch };
      },
      [`DELETE ${at}/branches/{id}`]: ({ params }) => {
        const before = branches.length;
        branches = branches.filter(({ id }) => id !== params.id);
        return branches.length < before ? {} : 404;
      },
      [`GET ${at}/branches/{id}/databases/neondb`]: () => ({ database: { owner_name: "postgres" } }),
      [`GET ${at}/connection_uri`]: () => ({ uri: `postgresql://postgres:${password}@${name}/neondb?sslmode=require` }),
    },
    { allowed: ({ headers }) => headers.get("authorization") === "Bearer napi_1" },
  );
  const [to, port] = server.address.split(":") as [string, string];
  const neon = (apiKey: string) =>
    service(
      "neon",
      { apiKey },
      (async (input: RequestInfo | URL, init?: RequestInit) => api(new Request(input, init))) as typeof fetch,
      async (asked) => {
        expect(asked).toBe(name);
        return { host: to, port: Number(port) };
      },
    );
  try {
    expect(await neon("napi_1").check()).toBe("ada");
    expect((await refused(() => neon("napi_2").check())).status).toBe(401);
    for (const copy of [false, true]) {
      const target = dynamicKinds.neon.settings.parse({ project: "shop", copy });
      const { naming, ...makes } = issuer("neon", neon("napi_1"), target);
      const one = {
        name: newName(naming),
        password: newPassword(naming?.password),
        until: new Date(Date.now() + 600_000),
      };
      const { fields } = await makes.issue(one);
      expect(fields.host).toBe(name);
      expect(branches).toHaveLength(copy ? 2 : 1);
      const inside = { ...fields, host: to, port: Number(port), user: fields.username, tls: "require" };
      expect(await connect("postgresql", inside).check()).toBeString();
      expect(Boolean(makes.renew)).toBe(!copy);
      await makes.remove({ name: one.name });
      await makes.remove({ name: one.name });
      expect(branches).toHaveLength(1);
      if (!copy) expect((await refused(() => connect("postgresql", inside).check())).status).toBe(401);
    }
  } finally {
    setDefaultCACertificates(trusted);
    await server.stop();
    rmSync(folder, { recursive: true });
  }
});

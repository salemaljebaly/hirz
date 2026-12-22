import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type BodyInput, contract, type MachineKind } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { importPKCS8, SignJWT } from "jose";
import { plant } from "../support/canaries";
import { aliyunSts, awsSts, jwksAt, network, oracleIdentity } from "../support/clouds";
import { cluster, directory, spire } from "../support/emulators";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";
import { altered, authority, broken, signer } from "../support/tokens";

const { machines, machineTemplates, secrets, projects } = contract;
const here = "http://localhost:3000";
const role = "arn:aws:sts::111122223333:assumed-role/api/i-0abc";
const aws = awsSts(role, "111122223333");
const aliyun = aliyunSts("acs:ram::42:assumed-role/api/session");
const oracle = oracleIdentity("ocid1.tenancy.oc1..t", "ocid1.user.oc1..u");
const tenant = crypto.randomUUID();
const google = await jwksAt("www.googleapis.com", "/oauth2/v3/certs");
const microsoft = await jwksAt("login.microsoftonline.com", `/${tenant}/discovery/v2.0/keys`);
const cloud: Parameters<typeof network>[0] = {
  ...aws.routes,
  ...aliyun.routes,
  ...oracle.routes,
  ...google.routes,
  ...microsoft.routes,
};

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
type Proof = BodyInput<typeof machines.signIn>;
const signIn = (proof: Proof, client: Client = server.client()) => client.call(machines.signIn, { body: proof });
const code = async (work: Promise<unknown>) => (await refused(work)).code;
let count = 0;
async function machine(kind: MachineKind, settings: Record<string, unknown> = {}, more = {}) {
  const made = await boss.call(machines.create, { body: { name: `${kind} ${++count}`, role: "auditor" } });
  await boss.call(machines.setMethod, { machine: made.id, kind, body: { settings, ...more } });
  return made;
}
const reasons = async () => {
  const { rows } = await server.database.system.execute<{ reason: string }>(
    sql`select details->>'reason' as reason from audit_events where action = 'machines.signIn' and outcome = 'refused' order by id desc limit 1`,
  );
  return rows[0]?.reason;
};

beforeAll(async () => {
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: network(cloud) });
  boss = await owner(server, "Boss");
}, 60_000);
afterAll(() => server.stop());

/** What every way of signing in has to do, asked the same way of each. */
type Kit = {
  settings: Record<string, unknown>;
  /** The same settings, made for somebody else. */
  others: Record<string, unknown>;
  good: () => Promise<Partial<Proof>>;
  bad: Record<string, () => Promise<Partial<Proof>>>;
};
function behaves(kind: Exclude<MachineKind, "universal" | "token">, make: () => Promise<Kit>) {
  test(`${kind}: a valid proof signs in; replayed, expired, for others or changed it is refused`, async () => {
    const { settings, others, good, bad } = await make();
    const { id } = await machine(kind, settings);
    const proof = (part: Partial<Proof>) => ({ method: kind, machine: id, ...part }) as Proof;
    const first = proof(await good());
    const { token, machine: who } = await signIn(first);
    expect(who.id).toBe(id);
    const client = server.client();
    client.token = token;
    expect((await client.call(contract.organizations.session, {})).actor).toMatchObject({ kind: "machine", id });
    if (kind !== "ldap") {
      expect([kind, await code(signIn(first))]).toEqual([kind, "not_signed_in"]);
      expect(await reasons()).toBe("This proof was already used.");
    }
    for (const [name, make] of Object.entries(bad)) {
      expect([name, await code(signIn(proof(await make())))]).toEqual([name, "not_signed_in"]);
      expect([name, await reasons()]).not.toEqual([name, "This proof was already used."]);
    }
    // The right proof of the wrong one.
    const other = await machine(kind, { ...settings, ...others });
    expect(await code(signIn({ ...proof(await good()), machine: other.id } as Proof))).toBe("not_signed_in");
    // And after the way is taken away, neither the proof nor the token works.
    await boss.call(machines.deleteMethod, { machine: id, kind });
    expect(await code(signIn(proof(await good())))).toBe("not_signed_in");
    expect(await code(client.call(contract.organizations.session, {}))).toBe("not_signed_in");
  }, 120_000);
}
const long = () => new Date(Date.now() - 20 * 60_000);
const tokens = (make: (claims?: Record<string, unknown>, seconds?: number) => Promise<string>, audience = "aud") => ({
  good: async () => ({ token: await make() }),
  bad: {
    expired: async () => ({ token: await make({}, -60) }),
    audience: async () => ({ token: await make({ [audience]: "https://elsewhere.example" }) }),
    signature: async () => ({ token: broken(await make()) }),
    claims: async () => ({ token: altered(await make(), { extra: "added later" }) }),
    unsigned: async () => {
      const [, body] = (await make()).split(".");
      return { token: `${Buffer.from('{"alg":"none"}').toString("base64url")}.${body}.` };
    },
  },
});

describe("clouds, against stand-ins that check signatures themselves", () => {
  behaves("aws", async () => ({
    settings: { principals: ["arn:aws:iam::111122223333:role/api"] },
    others: { principals: ["arn:aws:iam::111122223333:role/other"] },
    good: async () => ({ request: await aws.proof(here) }),
    bad: {
      expired: async () => ({ request: await aws.proof(here, long()) }),
      audience: async () => ({ request: await aws.proof("https://elsewhere.example") }),
      signature: async () => {
        const request = await aws.proof(here);
        const { authorization = "" } = request.headers;
        return {
          request: {
            ...request,
            headers: { ...request.headers, authorization: authorization.replace(/.{8}$/, "00000000") },
          },
        };
      },
      "another call": async () => ({
        request: { ...(await aws.proof(here)), body: "Action=GetSessionToken&Version=2011-06-15" },
      }),
    },
  }));
  behaves("gcp", async () => ({
    settings: { serviceAccounts: ["api@shop.iam.gserviceaccount.com"], reuse: "never" },
    others: { serviceAccounts: ["other@shop.iam.gserviceaccount.com"] },
    ...tokens((claims, seconds) =>
      google.sign(
        {
          iss: "https://accounts.google.com",
          aud: here,
          sub: "1",
          email: "api@shop.iam.gserviceaccount.com",
          email_verified: true,
          ...claims,
        },
        seconds,
      ),
    ),
  }));
  const principal = crypto.randomUUID();
  behaves("azure", async () => ({
    settings: { tenant, principals: [principal], reuse: "never" },
    others: { principals: [crypto.randomUUID()] },
    ...tokens((claims, seconds) =>
      microsoft.sign(
        {
          iss: `https://sts.windows.net/${tenant}/`,
          aud: "https://management.azure.com/",
          tid: tenant,
          oid: principal,
          ...claims,
        },
        seconds,
      ),
    ),
  }));
  behaves("alicloud", async () => ({
    settings: { principals: ["acs:ram::42:role/api"] },
    others: { principals: ["acs:ram::42:role/other"] },
    good: async () => ({ request: aliyun.proof(here) }),
    bad: {
      expired: async () => ({ request: aliyun.proof(here, long()) }),
      audience: async () => ({ request: aliyun.proof("https://elsewhere.example") }),
      signature: async () => {
        const { url, headers } = aliyun.proof(here);
        return { request: { url: url.replace(/SignatureNonce=[^&]+/, "SignatureNonce=other"), headers } };
      },
    },
  }));
  behaves("oci", async () => ({
    settings: { tenancy: "ocid1.tenancy.oc1..t", users: ["ocid1.user.oc1..u"] },
    others: { users: ["ocid1.user.oc1..other"] },
    good: async () => ({ request: oracle.proof(here) }),
    bad: {
      expired: async () => ({ request: oracle.proof(here, long()) }),
      audience: async () => ({ request: oracle.proof("https://elsewhere.example") }),
      signature: async () => {
        const { url, headers } = oracle.proof(here);
        return { request: { url, headers: { ...headers, "x-date": new Date(Date.now() + 5000).toUTCString() } } };
      },
      "another host": async () => ({
        request: { ...oracle.proof(here), url: "https://identity.evil.example/20160918/users/ocid1.user.oc1..u" },
      }),
    },
  }));
});

describe("keys and certificates", () => {
  behaves("jwt", async () => {
    const [old, own] = [await signer("ES256"), await signer("ES256")];
    return {
      settings: {
        keys: [old.pem, own.pem],
        issuer: "ci",
        audiences: ["hirz"],
        subjects: ["deploy-*"],
        claims: { "team.name": ["shop"] },
      },
      others: { claims: { "team.name": ["bank"] } },
      ...tokens((claims, seconds) =>
        own.sign({ iss: "ci", aud: "hirz", sub: "deploy-1", team: { name: "shop" }, ...claims }, seconds),
      ),
    };
  });
  behaves("tls", async () => {
    const [ca, stranger] = [await authority("Company"), await authority("Company")];
    const leaf = await ca.issue("api.shop.example");
    const between = await ca.issue("Between", { ca: true });
    type Leaf = Awaited<ReturnType<typeof ca.issue>>;
    const sign = async (own: Leaf, options: { aud?: string; seconds?: number; chain?: Leaf[] } = {}) => ({
      token: await new SignJWT({ jti: crypto.randomUUID() })
        .setProtectedHeader({ alg: "ES256", x5c: [own, ...(options.chain ?? [])].map((c) => c.der) })
        .setAudience(options.aud ?? here)
        .setExpirationTime(Math.floor(Date.now() / 1000) + (options.seconds ?? 120))
        .sign(await importPKCS8(own.key, "ES256")),
    });
    let round = 0;
    return {
      settings: { ca: ca.pem, names: ["*.shop.example"] },
      others: { names: ["other.example"] },
      // Straight from the authority, and through one in between.
      good: async () =>
        round++ % 2 ? sign(await ca.issue("b.shop.example", { by: between }), { chain: [between] }) : sign(leaf),
      bad: {
        expired: () => sign(leaf, { seconds: -60 }),
        "lives too long": () => sign(leaf, { seconds: 86_400 }),
        audience: () => sign(leaf, { aud: "https://elsewhere.example" }),
        signature: async () => ({ token: broken((await sign(leaf)).token) }),
        "old certificate": async () =>
          sign(await ca.issue("old.shop.example", { from: "20200101000000Z", to: "20210101000000Z" })),
        "same name, other authority": async () => sign(await stranger.issue("api.shop.example")),
        "made for servers": async () => sign(await ca.issue("web.shop.example", { use: "serverAuth" })),
        "issued by a leaf": async () => sign(await ca.issue("x.shop.example", { by: leaf }), { chain: [leaf] }),
        "the certificate of another": async () => {
          const thief = await stranger.issue("thief.example");
          return sign({ ...leaf, key: thief.key });
        },
      },
    };
  });
  behaves("spiffe", async () => {
    const [server, foreign] = [await spire("shop.example"), await spire("shop.example")];
    const id = "spiffe://shop.example/ns/web/sa/api";
    const token = async (from = server, audience = "hirz", name = id) => ({ token: await from.token(name, audience) });
    process.on("exit", () => void Promise.all([server.stop(), foreign.stop()]));
    const old = await server.token(id, "hirz", "1s");
    await Bun.sleep(32_000);
    return {
      settings: {
        trustDomain: "shop.example",
        ids: ["spiffe://shop.example/ns/*/sa/api"],
        audiences: ["hirz"],
        bundle: server.bundle,
      },
      others: { ids: ["spiffe://shop.example/ns/*/sa/other"] },
      good: () => token(),
      bad: {
        expired: async () => ({ token: old }),
        audience: () => token(server, "elsewhere"),
        signature: async () => ({ token: broken((await token()).token) }),
        "another server of that name": () => token(foreign),
        "another id": () => token(server, "hirz", "spiffe://shop.example/ns/web/sa/db"),
      },
    };
  });
});

describe("a real cluster and a real directory", () => {
  let kube: Awaited<ReturnType<typeof cluster>>;
  let people: Awaited<ReturnType<typeof directory>>;
  beforeAll(async () => {
    [kube, people] = await Promise.all([cluster(), directory()]);
    await kube.kubectl("create", "serviceaccount", "api");
    await kube.kubectl("create", "serviceaccount", "reviewer");
    await kube.kubectl(
      ...["create", "clusterrolebinding", "reviewer", "--clusterrole=system:auth-delegator"],
      "--serviceaccount=default:reviewer",
    );
    await kube.kubectl(
      ...["create", "clusterrolebinding", "keys", "--clusterrole=system:service-account-issuer-discovery"],
      "--group=system:unauthenticated",
    );
    // The issuer names itself as seen from inside the cluster.
    cloud["kubernetes.default.svc.cluster.local"] = (request) => {
      const { pathname } = new URL(request.url);
      return fetch(kube.host + pathname, { tls: { ca: kube.ca } });
    };
    const discovery = await fetch(`${kube.host}/.well-known/openid-configuration`, { tls: { ca: kube.ca } });
    const keys = new URL((await discovery.json()).jwks_uri);
    cloud[keys.host] = cloud["kubernetes.default.svc.cluster.local"]!;
  }, 90_000);
  afterAll(async () => {
    await Promise.all([kube?.stop(), people?.stop()]);
  });

  behaves("kubernetes", async () => {
    const token = async (name = "api", audience = "hirz") => ({ token: await kube.token(name, "default", audience) });
    return {
      settings: {
        host: kube.host,
        ca: kube.ca,
        reviewer: await kube.token("reviewer"),
        namespaces: ["default"],
        names: ["api"],
        audiences: ["hirz"],
        reuse: "never",
      },
      others: { names: ["other"] },
      good: () => token(),
      bad: {
        audience: () => token("api", "elsewhere"),
        signature: async () => ({ token: broken((await token()).token) }),
        "another account": () => token("reviewer"),
        "account that is gone": async () => {
          await kube.kubectl("create", "serviceaccount", "gone");
          const { token: last } = await token("gone");
          await kube.kubectl("delete", "serviceaccount", "gone");
          return { token: last };
        },
      },
    };
  });
  behaves("oidc", async () => {
    const issuer = "https://kubernetes.default.svc.cluster.local";
    const stranger = await signer();
    const sub = "system:serviceaccount:default:api";
    return {
      settings: { issuer, audiences: ["hirz"], subjects: ["system:serviceaccount:default:api"], claims: {} },
      others: { subjects: ["system:serviceaccount:default:other"] },
      good: async () => ({ token: await kube.token("api", "default", "hirz") }),
      bad: {
        expired: async () => ({ token: await stranger.sign({ iss: issuer, aud: "hirz", sub }, -60) }),
        audience: async () => ({ token: await kube.token("api", "default", "elsewhere") }),
        issuer: async () => ({ token: await stranger.sign({ iss: "https://elsewhere.example", aud: "hirz", sub }) }),
        signature: async () => ({ token: broken(await kube.token("api", "default", "hirz")) }),
        "signed by another": async () => ({ token: await stranger.sign({ iss: issuer, aud: "hirz", sub }) }),
      },
    };
  });
  behaves("ldap", async () => ({
    settings: { ...people.settings, attributes: { employeeType: ["service"] } },
    others: { attributes: { employeeType: ["robot"] } },
    good: async () => ({ user: "sami", password: "sami-password-1" }),
    bad: {
      "wrong password": async () => ({ user: "sami", password: "another password" }),
      "empty password": async () => ({ user: "sami", password: "" }),
      "injection in the name": async () => ({ user: "sam*", password: "sami-password-1" }),
      "a second question": async () => ({ user: "x)(|(uid=sami)", password: "sami-password-1" }),
      "without the attribute": async () => ({ user: "lina", password: "lina-password-1" }),
    },
  }));

  test("a changed address of a directory asks for the password again", async () => {
    const { id } = await machine("ldap", people.settings);
    const set = (settings: object) =>
      boss.call(machines.setMethod, { machine: id, kind: "ldap", body: { settings: settings as never } });
    const { bindPassword: _, ...open } = people.settings;
    const kept = await set({ ...open, base: "dc=example,dc=org" });
    expect(kept.hasSecret).toBe(true);
    expect(JSON.stringify(kept)).not.toContain(people.settings.bindPassword);
    expect(await signIn({ method: "ldap", machine: id, user: "lina", password: "lina-password-1" })).toBeTruthy();
    const moved = await refused(set({ ...open, url: "ldap://127.0.0.1:1" }));
    expect(moved.details.fields).toEqual(["bindPassword"]);
  });
});

describe("a client secret and a token", () => {
  test("a client secret works as often and as long as it may, and a changed one never", async () => {
    const { id } = await machine("universal");
    const make = (body = {}) => boss.call(machines.createClientSecret, { machine: id, body });
    const { clientId, clientSecret } = await make({ maxUses: 2, label: "CI" });
    const proof = (secret = clientSecret) => ({ method: "universal" as const, clientId, clientSecret: secret });
    expect(await code(signIn(proof(`${clientSecret.slice(0, -1)}!`)))).toBe("not_signed_in");
    // Five at once share two uses.
    const all = await Promise.allSettled(Array.from({ length: 5 }, () => signIn(proof())));
    expect(all.filter((a) => a.status === "fulfilled")).toHaveLength(2);
    expect(await code(signIn(proof()))).toBe("not_signed_in");
    const ended = await make({ days: 1 });
    await server.database.system.execute(sql`update client_secrets set expires_at = now() where id = ${ended.id}`);
    expect(await code(signIn(proof(ended.clientSecret)))).toBe("not_signed_in");
    // The secret of one machine does not open another.
    const other = await machine("universal");
    const { clientSecret: theirs } = await boss.call(machines.createClientSecret, { machine: other.id, body: {} });
    expect(await code(signIn(proof(theirs)))).toBe("not_signed_in");
    const good = await make();
    expect(await signIn(proof(good.clientSecret))).toBeTruthy();
    await boss.call(machines.revokeClientSecret, { machine: id, secret: good.id });
    expect(await code(signIn(proof(good.clientSecret)))).toBe("not_signed_in");
  });

  test("a token past its lifetime, its uses or its network is refused", async () => {
    const { id } = await machine("token", {}, { tokenMaxUses: 3, networks: ["10.0.0.0/8"] });
    const make = async () => {
      const client = server.client();
      const made = await boss.call(machines.createToken, { machine: id, body: { name: "Old server" } });
      client.token = made.token;
      return Object.assign(client, { id: made.id });
    };
    const look = (client: Client) => client.call(contract.organizations.session, {});
    const used = await make();
    const all = await Promise.allSettled(Array.from({ length: 6 }, () => look(used)));
    expect(all.filter((a) => a.status === "fulfilled")).toHaveLength(3);
    const away = await make();
    away.address = "192.0.2.7";
    expect(await code(look(away))).toBe("network_not_allowed");
    away.address = "10.1.1.1";
    expect(await look(away)).toBeTruthy();
    // Narrowing the networks later holds for tokens that were made before.
    await boss.call(machines.setMethod, { machine: id, kind: "token", body: { networks: ["10.9.0.0/16"] } });
    expect(await code(look(away))).toBe("network_not_allowed");
    const ended = await make();
    ended.address = "10.9.0.1";
    await server.database.system.execute(sql`update tokens set expires_at = now() where id = ${ended.id}`);
    expect(await code(look(ended))).toBe("not_signed_in");
    const changed = await make();
    changed.address = "10.9.0.1";
    changed.token = `${changed.token!.slice(0, -2)}xx`;
    expect(await code(look(changed))).toBe("not_signed_in");
  });
});

test("a leaked identity is cut off everywhere with one action", async () => {
  const { id } = await machine("universal");
  await boss.call(machines.setMethod, { machine: id, kind: "token", body: {} });
  const { slug } = await boss.call(projects.create, { body: { name: "Leak" } });
  await boss.call(projects.grant, { project: slug, body: { principal: { kind: "machine", id }, role: "developer" } });
  const { clientId, clientSecret } = await boss.call(machines.createClientSecret, { machine: id, body: {} });
  const clients = await Promise.all(
    ["a", "b", "c"].map(async (name) => {
      const client = server.client();
      client.token =
        name === "a"
          ? (await boss.call(machines.createToken, { machine: id, body: { name } })).token
          : (await signIn({ method: "universal", clientId, clientSecret })).token;
      return client;
    }),
  );
  const read = (client: Client) => client.call(secrets.list, { project: slug, query: { environment: "dev" } });
  for (const client of clients) expect(await read(client)).toBeTruthy();
  expect(await boss.call(machines.cutOff, { machine: id })).toEqual({ tokens: 3, clientSecrets: 1 });
  for (const client of clients) expect(await code(read(client))).toBe("not_signed_in");
  expect(await code(signIn({ method: "universal", clientId, clientSecret }))).toBe("not_signed_in");
  // Turning it on again does not bring the leaked secrets back.
  await boss.call(machines.update, { machine: id, body: { disabled: false } });
  for (const client of clients) expect(await code(read(client))).toBe("not_signed_in");
  expect(await code(signIn({ method: "universal", clientId, clientSecret }))).toBe("not_signed_in");
});

test("changing a template changes every identity that uses it", async () => {
  const issuer = await signer("ES256");
  const settings = { keys: [issuer.pem], audiences: ["hirz"], subjects: ["ci"] };
  const template = await boss.call(machineTemplates.create, { body: { name: "CI", kind: "jwt", settings } });
  const made = await Promise.all(
    [{}, {}, { subjects: ["own"] }].map(async (own) => {
      const { id } = await boss.call(machines.create, { body: { name: `Shared ${++count}` } });
      await boss.call(machines.setMethod, { machine: id, kind: "jwt", body: { template: template.id, settings: own } });
      return id;
    }),
  );
  const enter = async (id: string, sub: string, aud = "hirz") =>
    signIn({ method: "jwt", machine: id, token: await issuer.sign({ sub, aud }) }).then(
      () => true,
      () => false,
    );
  const all = async (sub: string, aud?: string) => Promise.all(made.map((id) => enter(id, sub, aud)));
  expect(await all("ci")).toEqual([true, true, false]);
  expect(await all("own")).toEqual([false, false, true]);
  const changed = await boss.call(machineTemplates.update, {
    template: template.id,
    body: { settings: { ...settings, audiences: ["hirz-2"], subjects: ["ci-2"] } },
  });
  expect(changed.machines).toBe(3);
  expect(await all("ci")).toEqual([false, false, false]);
  expect(await all("ci-2", "hirz-2")).toEqual([true, true, false]);
  expect(await all("own", "hirz-2")).toEqual([false, false, true]);
  // In use, so it stays; and nothing incomplete is taken.
  expect(await code(boss.call(machineTemplates.delete, { template: template.id }))).toBe("in_use");
  expect(
    await code(boss.call(machineTemplates.update, { template: template.id, body: { settings: { audiences: ["x"] } } })),
  ).toBe("invalid_request");
});

test("the lists tell how a machine signs in, when it last did, and who uses shared settings", async () => {
  const shared = await boss.call(machineTemplates.create, {
    body: {
      kind: "oidc",
      name: "Pipelines",
      settings: { issuer: "https://ci.example", audiences: ["a"], subjects: ["b"] },
    },
  });
  const made = await machine("universal");
  await boss.call(machines.setMethod, { machine: made.id, kind: "oidc", body: { template: shared.id } });
  const { clientId, clientSecret } = await boss.call(machines.createClientSecret, { machine: made.id, body: {} });
  const find = async () =>
    (await boss.call(machines.list, { query: { limit: 200 } })).items.find((m) => m.id === made.id)!;
  expect(await find()).toMatchObject({ methods: ["oidc", "universal"], lastUsedAt: null });
  const { token } = await signIn({ method: "universal", clientId, clientSecret });
  await Object.assign(server.client(), { token }).call(projects.list);
  expect((await find()).lastUsedAt).not.toBeNull();
  const { items } = await boss.call(machineTemplates.list);
  expect(items.find((t) => t.id === shared.id)!.machines).toBe(1);
});

test("nobody becomes more through a machine", async () => {
  const lead = await join(server, boss, "Lead", "admin");
  const { id } = await boss.call(machines.create, { body: { name: "Powerful", role: "owner" } });
  await boss.call(machines.setMethod, { machine: id, kind: "token", body: {} });
  await boss.call(machines.setMethod, { machine: id, kind: "universal", body: {} });
  for (const attempt of [
    () => lead.call(machines.create, { body: { name: "Mine", role: "owner" } }),
    () => lead.call(machines.createToken, { machine: id, body: { name: "x" } }),
    () => lead.call(machines.createClientSecret, { machine: id, body: {} }),
    () => lead.call(machines.setMethod, { machine: id, kind: "token", body: { tokenSeconds: 60 } }),
    () => lead.call(machines.update, { machine: id, body: { role: "admin" } }),
  ])
    expect(await code(attempt())).toBe("not_allowed");
  // Stopping something is never too much.
  expect(await lead.call(machines.cutOff, { machine: id })).toBeTruthy();
  void plant;
});

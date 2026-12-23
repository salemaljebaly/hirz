import { expect, test } from "bun:test";
import type { ConnectionKind, DynamicKind, RotationKind } from "@hirz/contracts";
import { dynamicKinds } from "@hirz/contracts";
import { type Grant, newName, newPassword, type ProviderError } from "@hirz/providers";
import { issuer, rotor, service } from "@hirz/providers/services";
import { container } from "./containers";

/**
 * Databases themselves say whether a credential works, may do what was asked
 * and nothing else, and is gone afterwards. Needs Docker. `ONLY=redis,kafka`
 * runs some of them.
 */
const only = Bun.env.ONLY?.split(",");
const reach = async (host: string, port: number) => ({ host, port });
const password = "correct-horse-1";
const host = "127.0.0.1";
type Fields = Record<string, string>;
type Story = {
  connection: ConnectionKind;
  start(): Promise<Record<string, unknown>>;
  /** Tables and accounts that the story needs. */
  prepare?(settings: any): Promise<unknown>;
  target: Record<string, unknown>;
  may(fields: Fields, settings: any): Promise<unknown>;
  mayNot(fields: Fields, settings: any): Promise<unknown>;
  /** The database itself ends the user when the time is over. */
  ends?: boolean;
  rotation?: { kind: RotationKind; settings: Record<string, unknown> };
};
const connect = (kind: ConnectionKind, settings: any): any => service(kind, settings, fetch, reach);
const as = (kind: ConnectionKind, settings: any, fields: Fields = {}) =>
  connect(kind, { ...settings, ...(fields.username && { user: fields.username, password: fields.password }) });
/** Statements as somebody, each on its own. */
const sql =
  (kind: ConnectionKind, database?: string) =>
  async (settings: any, fields: Fields, ...statements: string[]) => {
    for (const statement of statements)
      await as(kind, settings, fields).as(database ? { database } : {}, (run: any) => run.run(statement));
  };
/** What was there from the run before. */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);
const port = (from: number, to: number) => ["-p", `${host}:${from}:${to}`];
const env = (values: Fields) => Object.entries(values).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
/** Runs a container until our own check says yes. */
const running = async (
  kind: ConnectionKind,
  name: string,
  options: string[],
  image: string,
  command: string[],
  settings: Record<string, unknown>,
) => {
  await container(name, options, image, command, () => connect(kind, settings).check());
  return settings;
};
const rest = async (url: string, fields: Fields, method = "GET", body?: unknown) => {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Basic ${btoa(`${fields.username}:${fields.password}`)}`,
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 200)}`);
  return text;
};

const [pg, my, ms, ora, ch, ca, ase] = [
  sql("postgresql", "hirz_story"),
  sql("mysql"),
  sql("mssql"),
  sql("oracle"),
  sql("clickhouse"),
  sql("cassandra"),
  sql("sap-ase"),
];
const redis = (settings: any, fields: Fields, ...command: string[]) =>
  as("redis", settings, fields).as({}, (call: any) => call(...command));
const mongo = (settings: any, fields: Fields, command: object) =>
  as("mongodb", settings, fields).as({}, (run: any) => run("shop", command));
const accounts = ["app_a", "app_b"];
const kafkaClient = async (settings: any, { username, password }: Fields) => {
  const { Admin, Producer, stringSerializers } = await import("@platformatic/kafka");
  const options = {
    clientId: "story",
    bootstrapBrokers: settings.brokers,
    retries: 0,
    sasl: { mechanism: "SCRAM-SHA-512" as const, username: username!, password: password! },
  };
  return { Admin, Producer, options, stringSerializers };
};

const stories: { [K in DynamicKind]?: Story } = {
  postgresql: {
    connection: "postgresql",
    start: async () => ({
      host,
      port: 54329,
      user: "postgres",
      password: "postgres",
      database: "postgres",
      tls: "off",
    }),
    async prepare(settings) {
      await quietly(sql("postgresql")(settings, {}, "create database hirz_story"));
      await pg(settings, {}, "create table if not exists orders (id int)", "delete from orders");
      for (const name of accounts) await quietly(pg(settings, {}, `create role ${name} login password 'old'`));
    },
    target: { database: "hirz_story", schema: "public", rights: "read" },
    may: (fields, settings) => pg(settings, fields, "select * from orders"),
    mayNot: (fields, settings) => pg(settings, fields, "insert into orders values (1)"),
    ends: true,
    rotation: { kind: "postgres-credentials", settings: { accounts } },
  },
  mysql: {
    connection: "mysql",
    start: () =>
      running(
        "mysql",
        "mysql",
        [...port(33306, 3306), ...env({ MYSQL_ROOT_PASSWORD: password })],
        "mysql:9",
        ["--performance-schema=0", "--innodb-buffer-pool-size=64M"],
        {
          host,
          port: 33306,
          user: "root",
          password,
          tls: "trust",
        },
      ),
    async prepare(settings) {
      await my(
        settings,
        {},
        "create database if not exists shop",
        "create table if not exists shop.orders (id int)",
        ...accounts.map((name) => `create user if not exists ${name} identified by 'Old-password-1'`),
      );
    },
    target: { database: "shop", rights: "read" },
    may: (fields, settings) => my(settings, fields, "select * from shop.orders"),
    mayNot: (fields, settings) => my(settings, fields, "insert into shop.orders values (1)"),
    rotation: { kind: "mysql-credentials", settings: { accounts } },
  },
  mssql: {
    connection: "mssql",
    start: () =>
      running(
        "mssql",
        "mssql",
        [...port(31433, 1433), ...env({ ACCEPT_EULA: "Y", MSSQL_SA_PASSWORD: `${password}A` })],
        "mcr.microsoft.com/mssql/server:2025-latest",
        [],
        { host, port: 31433, user: "sa", password: `${password}A`, database: "master", tls: "trust" },
      ),
    async prepare(settings) {
      await ms(
        settings,
        {},
        "if db_id('shop') is null create database shop",
        "if object_id('shop.dbo.orders') is null create table shop.dbo.orders (id int)",
        ...accounts.map(
          (name) => `if suser_id('${name}') is null create login ${name} with password = 'Old-password-1'`,
        ),
      );
    },
    target: { database: "shop", schema: "dbo", rights: "read" },
    may: (fields, settings) => ms(settings, fields, "select * from shop.dbo.orders"),
    mayNot: (fields, settings) => ms(settings, fields, "insert into shop.dbo.orders values (1)"),
    rotation: { kind: "mssql-credentials", settings: { accounts } },
  },
  oracle: {
    connection: "oracle",
    start: () =>
      running(
        "oracle",
        "oracle",
        [...port(31521, 1521), ...env({ ORACLE_PASSWORD: password })],
        "gvenzl/oracle-free:slim-faststart",
        [],
        { host, port: 31521, service: "FREEPDB1", user: "system", password, tls: "off" },
      ),
    async prepare(settings) {
      await quietly(ora(settings, {}, 'create user shop identified by "Old_password_1" quota unlimited on users'));
      await quietly(ora(settings, {}, "create table shop.orders (id number)"));
      for (const name of accounts) {
        await quietly(ora(settings, {}, `create user ${name} identified by "Old_password_1"`));
        await ora(settings, {}, `grant create session to ${name}`);
      }
    },
    target: { schema: "SHOP", rights: "read" },
    may: (fields, settings) => ora(settings, fields, "select * from shop.orders"),
    mayNot: (fields, settings) => ora(settings, fields, "insert into shop.orders values (1)"),
    rotation: { kind: "oracledb-credentials", settings: { accounts: accounts.map((name) => name.toUpperCase()) } },
  },
  clickhouse: {
    connection: "clickhouse",
    start: () =>
      running(
        "clickhouse",
        "clickhouse",
        [
          ...port(38123, 8123),
          ...env({
            CLICKHOUSE_USER: "boss",
            CLICKHOUSE_PASSWORD: password,
            CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: "1",
          }),
        ],
        "clickhouse/clickhouse-server:latest-alpine",
        [],
        { url: `http://${host}:38123`, user: "boss", password },
      ),
    async prepare(settings) {
      await ch(
        settings,
        {},
        "create table if not exists default.orders (id Int32) engine = MergeTree order by id",
        ...accounts.map((name) => `create user if not exists ${name} identified by 'old'`),
      );
    },
    target: { database: "default", rights: "read" },
    may: (fields, settings) => ch(settings, fields, "select * from default.orders"),
    mayNot: (fields, settings) => ch(settings, fields, "insert into default.orders values (1)"),
    ends: true,
    rotation: { kind: "clickhouse-credentials", settings: { accounts } },
  },
  cassandra: {
    connection: "cassandra",
    async start() {
      const settings = {
        hosts: [`${host}:39042`],
        datacenter: "datacenter1",
        user: "cassandra",
        password: "cassandra",
        tls: "off",
      };
      const signIn =
        "sed -i 's/AllowAllAuthenticator/PasswordAuthenticator/; s/AllowAllAuthorizer/CassandraAuthorizer/' /etc/cassandra/cassandra.yaml; exec docker-entrypoint.sh cassandra -f";
      return running(
        "cassandra",
        "cassandra",
        [...port(39042, 9042), ...env({ MAX_HEAP_SIZE: "512M", HEAP_NEWSIZE: "128M" }), "--entrypoint", "bash"],
        "cassandra:5",
        ["-c", signIn],
        settings,
      );
    },
    async prepare(settings) {
      await ca(
        settings,
        {},
        "create keyspace if not exists shop with replication = {'class':'SimpleStrategy','replication_factor':1}",
        "create table if not exists shop.orders (id int primary key)",
      );
    },
    target: { keyspace: "shop", rights: "read" },
    may: (fields, settings) => ca(settings, fields, "select * from shop.orders"),
    mayNot: (fields, settings) => ca(settings, fields, "insert into shop.orders (id) values (1)"),
  },
  "sap-ase": {
    connection: "sap-ase",
    // The image has a demonstration password that everybody knows.
    start: () =>
      running("sap-ase", "sybase", ["--privileged", ...port(35000, 5000)], "datagrip/sybase:16.0", [], {
        host,
        port: 35000,
        user: "sa",
        password: "myPassword",
        tls: "off",
      }),
    async prepare(settings) {
      const here = sql("sap-ase", "tempdb");
      await quietly(here(settings, {}, "exec sp_addgroup readers"));
      await quietly(here(settings, {}, "create table tempdb..orders (id int)"));
      await here(settings, {}, "grant select on orders to readers");
    },
    target: { database: "tempdb", group: "readers" },
    may: (fields, settings) => ase(settings, fields, "select * from tempdb..orders"),
    mayNot: (fields, settings) => ase(settings, fields, "insert tempdb..orders values (1)"),
  },
  "mongo-db": {
    connection: "mongodb",
    start: () =>
      running(
        "mongodb",
        "mongodb",
        [...port(37017, 27017), ...env({ MONGO_INITDB_ROOT_USERNAME: "root", MONGO_INITDB_ROOT_PASSWORD: password })],
        "mongo:8",
        [],
        { hosts: [`${host}:37017`], srv: false, user: "root", password, authDatabase: "admin", tls: "off" },
      ),
    async prepare(settings) {
      const run = (command: object) =>
        as("mongodb", settings).as({}, (run: any) => run("admin", command)) as Promise<unknown>;
      for (const name of accounts) await quietly(run({ createUser: name, pwd: "old", roles: ["read"] }));
    },
    target: { database: "shop", rights: "read", roles: [] },
    may: (fields, settings) => mongo(settings, fields, { find: "orders" }),
    mayNot: (fields, settings) => mongo(settings, fields, { insert: "orders", documents: [{ id: 1 }] }),
    rotation: { kind: "mongodb-credentials", settings: { accounts, database: "admin" } },
  },
  redis: {
    connection: "redis",
    start: () =>
      running("redis", "redis", port(36379, 6379), "redis:8-alpine", ["--requirepass", password], {
        host,
        port: 36379,
        user: "default",
        password,
        tls: "off",
      }),
    async prepare(settings) {
      await redis(settings, {}, "SET", "cache:1", "yes");
      await redis(settings, {}, "SET", "other:1", "no");
      for (const name of accounts) await redis(settings, {}, "ACL", "SETUSER", name, "on", ">old", "~*", "+get");
    },
    target: { keys: "cache:*", rights: "read" },
    async may(fields, settings) {
      expect(await redis(settings, fields, "GET", "cache:1")).toBe("yes");
      await expect(redis(settings, fields, "GET", "other:1")).rejects.toThrow("NOPERM");
    },
    mayNot: (fields, settings) => redis(settings, fields, "SET", "cache:1", "no"),
    rotation: { kind: "redis-credentials", settings: { accounts } },
  },
  "rabbit-mq": {
    connection: "rabbitmq",
    start: () =>
      running(
        "rabbitmq",
        "rabbitmq",
        [...port(35672, 15672), ...env({ RABBITMQ_DEFAULT_USER: "boss", RABBITMQ_DEFAULT_PASS: password })],
        "rabbitmq:4-management-alpine",
        [],
        { url: `http://${host}:35672`, user: "boss", password },
      ),
    prepare: ({ url, user }) => {
      const boss = { username: user, password };
      return rest(`${url}/api/queues/%2F/orders`, boss, "PUT", { durable: true }).then(() =>
        rest(`${url}/api/exchanges/%2F/amq.default/publish`, boss, "POST", {
          properties: {},
          routing_key: "orders",
          payload: "one",
          payload_encoding: "string",
        }),
      );
    },
    target: { vhost: "/", read: "^orders$", write: "", configure: "", tags: ["management"] },
    may: (fields, { url }) =>
      rest(`${url}/api/queues/%2F/orders/get`, fields, "POST", {
        count: 1,
        ackmode: "ack_requeue_true",
        encoding: "auto",
      }),
    mayNot: (fields, { url }) => rest(`${url}/api/queues/%2F/other`, fields, "PUT", {}),
  },
  couchbase: {
    connection: "couchbase",
    async start() {
      const [url, settings] = [`http://${host}:38091`, { url: `http://${host}:38091`, user: "boss", password }];
      const form = async (path: string, body: Fields) => {
        const response = await fetch(url + path, { method: "POST", body: new URLSearchParams(body) });
        if (!response.ok) throw new Error(await response.text());
      };
      await container("couchbase", port(38091, 8091), "couchbase:community", [], async () => {
        if (
          await connect("couchbase", settings)
            .check()
            .catch(() => undefined)
        )
          return;
        await form("/clusterInit", {
          username: "boss",
          password,
          services: "kv",
          port: "SAME",
          memoryQuota: "256",
          clusterName: "story",
        });
      });
      return settings;
    },
    prepare: async ({ url }) => {
      const headers = { authorization: `Basic ${btoa(`boss:${password}`)}` };
      const body = new URLSearchParams({ name: "shop", ramQuotaMB: "100", bucketType: "couchbase" });
      await fetch(`${url}/pools/default/buckets`, { method: "POST", headers, body });
    },
    // The free edition knows three roles.
    target: { bucket: "shop", rights: "own", roles: ["bucket_full_access[shop]"] },
    may: (fields, { url }) => rest(`${url}/pools/default/buckets/shop`, fields),
    mayNot: (fields, { url }) => rest(`${url}/settings/rbac/users`, fields),
  },
  "elastic-search": {
    connection: "elasticsearch",
    start: () =>
      running(
        "elasticsearch",
        "elasticsearch",
        [
          ...port(39200, 9200),
          ...env({
            ELASTIC_PASSWORD: password,
            "discovery.type": "single-node",
            "xpack.security.http.ssl.enabled": "false",
            "cluster.routing.allocation.disk.threshold_enabled": "false",
            ES_JAVA_OPTS: "-Xms512m -Xmx512m",
          }),
        ],
        "elasticsearch:9.2.3",
        [],
        { url: `http://${host}:39200`, user: "elastic", password },
      ),
    prepare: ({ url }) => rest(`${url}/shop/_doc/1`, { username: "elastic", password }, "PUT", { id: 1 }),
    target: { indices: ["shop"], rights: "read", roles: [] },
    may: (fields, { url }) => rest(`${url}/shop/_doc/1`, fields),
    mayNot: (fields, { url }) => rest(`${url}/shop/_doc/2`, fields, "PUT", { id: 2 }),
  },
  milvus: {
    connection: "milvus",
    start: () =>
      running(
        "milvus",
        "milvus",
        [
          ...port(39530, 19530),
          "--security-opt",
          "seccomp:unconfined",
          ...env({
            ETCD_USE_EMBED: "true",
            ETCD_DATA_DIR: "/var/lib/milvus/etcd",
            COMMON_STORAGETYPE: "local",
            DEPLOY_MODE: "STANDALONE",
            COMMON_SECURITY_AUTHORIZATIONENABLED: "true",
          }),
        ],
        "milvusdb/milvus:latest",
        ["milvus", "run", "standalone"],
        { url: `http://${host}:39530`, user: "root", password: "Milvus" },
      ),
    prepare: (settings) => quietly(connect("milvus", settings).api("/roles/create", { roleName: "readers" })),
    target: { roles: ["readers"] },
    may: ({ token }, { url }) =>
      fetch(`${url}/v2/vectordb/collections/list`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
      }).then(async (response) => expect((await response.json()).code).toBe(0)),
    mayNot: (fields, settings) => as("milvus", settings, fields).api("/users/create", { userName: "x1", password }),
  },
  kafka: {
    connection: "kafka",
    async start() {
      const settings = {
        brokers: [`${host}:39092`],
        user: "boss",
        password,
        mechanism: "SCRAM-SHA-512",
        tls: "off",
      };
      const login = "org.apache.kafka.common.security.scram.ScramLoginModule required";
      const config = {
        "node.id": "1",
        "process.roles": "broker,controller",
        "controller.quorum.voters": "1@localhost:9093",
        listeners: "CLIENT://:9092,CONTROLLER://:9093",
        "advertised.listeners": `CLIENT://${host}:39092`,
        "listener.security.protocol.map": "CLIENT:SASL_PLAINTEXT,CONTROLLER:PLAINTEXT",
        "controller.listener.names": "CONTROLLER",
        "inter.broker.listener.name": "CLIENT",
        "sasl.mechanism.inter.broker.protocol": "SCRAM-SHA-512",
        "sasl.enabled.mechanisms": "SCRAM-SHA-512",
        "listener.name.client.scram-sha-512.sasl.jaas.config": `${login} username="boss" password="${password}";`,
        "authorizer.class.name": "org.apache.kafka.metadata.authorizer.StandardAuthorizer",
        "super.users": "User:boss;User:ANONYMOUS",
        "offsets.topic.replication.factor": "1",
        "log.dirs": "/tmp/logs",
      };
      const file = Object.entries(config)
        .map(([name, value]) => `${name}=${value}`)
        .join("\n");
      const run = `printf '%s' "$CONFIG" > /tmp/k.properties; /opt/kafka/bin/kafka-storage.sh format -t story-cluster-id-000001 -c /tmp/k.properties --add-scram 'SCRAM-SHA-512=[name=boss,password=${password}]' && exec /opt/kafka/bin/kafka-server-start.sh /tmp/k.properties`;
      return running(
        "kafka",
        "kafka",
        [...port(39092, 9092), ...env({ CONFIG: file, KAFKA_HEAP_OPTS: "-Xmx512m" }), "--entrypoint", "bash"],
        "apache/kafka:latest",
        ["-c", run],
        settings,
      );
    },
    async prepare(settings) {
      const { Admin, options } = await kafkaClient(settings, { username: "boss", password });
      const admin = new Admin(options);
      await quietly(admin.createTopics({ topics: ["shop.orders", "other"] }));
      await admin.close();
    },
    target: { topics: ["shop.*"], rights: "write", groups: ["*"] },
    async may(fields, settings) {
      const { Producer, options, stringSerializers } = await kafkaClient(settings, fields);
      const producer = new Producer({ ...options, serializers: stringSerializers });
      await producer
        .send({ messages: [{ topic: "shop.orders", key: "a", value: "b" }] })
        .finally(() => producer.close());
    },
    async mayNot(fields, settings) {
      const { Producer, options, stringSerializers } = await kafkaClient(settings, fields);
      const producer = new Producer({ ...options, serializers: stringSerializers });
      await producer.send({ messages: [{ topic: "other", key: "a", value: "b" }] }).finally(() => producer.close());
    },
  },
};
const refused = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return error as ProviderError;
  }
  throw new Error("It was let in.");
};

for (const [name, story] of Object.entries(stories).filter(([kind]) => !only || only.includes(kind))) {
  const kind = name as DynamicKind;
  test(`${kind}, the real thing`, async () => {
    const settings = await story.start();
    await story.prepare?.(settings);
    const from = connect(story.connection, settings);
    expect(await from.check()).toBeString();
    const wrong = await refused(() => connect(story.connection, { ...settings, password: "Wrong_1234" }).check());
    expect([401, wrong.message]).toEqual([wrong.status, wrong.message]);
    const nowhere = { ...settings, port: 1, url: `http://${host}:1`, hosts: [`${host}:1`], brokers: [`${host}:1`] };
    expect((await refused(() => connect(story.connection, nowhere).check())).code).toBe("unreachable");

    const target = dynamicKinds[kind].settings.parse(story.target);
    const { naming, ...makes } = issuer(kind, from, target as never);
    const grant = (seconds: number): Grant => ({
      name: newName(naming),
      password: newPassword(naming?.password),
      until: new Date(Date.now() + seconds * 1000),
    });
    const [one, other] = [grant(600), grant(600)];
    const { fields, handle } = await makes.issue(one);
    expect(Object.keys(fields).sort()).toEqual([...dynamicKinds[kind].fields].sort());
    await makes.issue(other);
    await story.may(fields, settings);
    expect((await refused(() => story.mayNot(fields, settings))).message).not.toContain(one.password);
    await makes.renew?.({ name: one.name, handle }, new Date(Date.now() + 1_200_000));
    await story.may(fields, settings);
    await makes.remove({ name: one.name, handle });
    // Some look at the password again only after two seconds.
    for (let i = 0; ; i++) {
      const works = await story.may(fields, settings).then(
        () => true,
        () => false,
      );
      if (!works) break;
      if (i === 20) throw new Error("It works after its end.");
      await Bun.sleep(500);
    }
    // Once more is fine, without a handle too, and so is one that never was.
    await makes.remove({ name: one.name });
    await makes.remove({ name: other.name });
    await makes.remove({ name: newName(naming) });
    if (story.ends) {
      const short = grant(3);
      const { fields } = await makes.issue(short);
      await story.may(fields, settings);
      await Bun.sleep(4000);
      await refused(() => story.may(fields, settings));
      await makes.remove(short);
    }
    if ("create" in dynamicKinds[kind].settings.shape) {
      const own = { ...story.target, rights: "own", create: "selec '{{password}}' oops;" };
      const bad = grant(60);
      const { message } = await refused(() => issuer(kind, from, own as never).issue(bad));
      expect(message).not.toContain(bad.password);
      expect(message).toContain("refused");
    }

    if (!story.rotation) return;
    const turns = rotor(story.rotation.kind, from, story.rotation.settings as never);
    if (turns.how !== "turns") throw new Error("Accounts take turns here.");
    const [account] = story.rotation.settings.accounts as [string];
    const [first, second] = [newPassword(), newPassword()];
    await turns.set(account, first);
    await turns.check(account, first);
    expect((await refused(() => turns.check(account, second))).status).toBe(401);
    if (turns.add && turns.drop) {
      await turns.add(account, second);
      await turns.check(account, first);
      await turns.check(account, second);
      await turns.drop(account, first);
      await turns.drop(account, first);
    } else await turns.set(account, second);
    await turns.check(account, second);
    expect((await refused(() => turns.check(account, first))).status).toBe(401);
  }, 280_000);
}

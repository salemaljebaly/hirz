import { testDatabaseUrl } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { type ClientConfig, Client as Pg } from "pg";
import { owner, testServer } from "./server";
import { Road } from "./syncs";

/** Statements as somebody at the test database server, on a connection of their own. */
export async function ask(as: string | ClientConfig, ...statements: string[]) {
  const client = new Pg(typeof as === "string" ? { connectionString: as } : as);
  // A user that is dropped takes its connection along.
  client.on("error", () => {});
  await client.connect();
  try {
    let rows: Record<string, unknown>[] = [];
    for (const statement of statements) rows = (await client.query(statement)).rows;
    return rows;
  } finally {
    await client.end().catch(() => undefined);
  }
}
export const fails = async (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: Error) => error.message,
  );

/** The users that were made for this database and have rights in it. Other tests make some at the same time. */
export const madeIn = async (as: string | ClientConfig) =>
  (
    await ask(
      as,
      `select distinct r.rolname as name from pg_shdepend d join pg_roles r on r.oid = d.refobjid
       where d.refclassid = 'pg_authid'::regclass and r.rolname like 'hirz\\_%' and not r.rolname = any('{hirz_app,hirz_system}')
         and (d.dbid = (select oid from pg_database where datname = current_database())
           or d.classid = 'pg_database'::regclass and d.objid = (select oid from pg_database where datname = current_database()))`,
    )
  ).map(({ name }) => name as string);

/** A database that belongs to somebody else, with one table, and a way to count who may sign in to it. */
export async function customer() {
  const name = `shop_${crypto.randomUUID().slice(0, 8)}`;
  const admin = new URL(testDatabaseUrl());
  await ask(admin.href, `create database ${name}`);
  admin.pathname = `/${name}`;
  await ask(admin.href, "create table orders (id int)", "insert into orders values (1)");
  const place = { host: admin.hostname, port: Number(admin.port), database: name };
  return {
    ...place,
    url: admin.href,
    settings: { ...place, user: admin.username, password: decodeURIComponent(admin.password), tls: "off" },
    is: async (role: string) =>
      (await ask(admin.href, `select from pg_roles where rolname = '${role.replaceAll("'", "''")}'`)).length > 0,
    async drop() {
      const url = testDatabaseUrl();
      const left = await madeIn(admin.href);
      await ask(url, `drop database ${name} with (force)`);
      for (const name of left) await ask(url, `drop role if exists "${name}"`).catch(() => undefined);
    },
  };
}

/** A server, an owner with a project, and a database of a customer that both know. */
export async function customerBench() {
  const road = new Road();
  const server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: road.send });
  const shop = await customer();
  const boss = await owner(server, "Boss");
  const { slug: project } = await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const connection = await boss.call(contract.connections.create, {
    body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
  });
  return {
    road,
    server,
    shop,
    boss,
    project,
    connection,
    async stop() {
      await server.stop();
      await shop.drop();
    },
  };
}

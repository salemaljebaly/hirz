import type { AccountKind } from "@hirz/contracts";
import { clickhouseConsole } from "./clickhouse";
import type { Console, ConsoleLogin, Opens, Road } from "./console";
import { mongoConsole } from "./mongodb";
import { mssqlConsole } from "./mssql";
import { mysqlConsole } from "./mysql";
import { oracleConsole } from "./oracle";
import { postgresConsole } from "./postgres";
import { redisConsole } from "./redis";
import { snowflakeConsole } from "./snowflake";

export type { Console, ConsoleLogin, Road, Table } from "./console";

const consoles = {
  postgresql: postgresConsole,
  cockroachdb: postgresConsole,
  mysql: mysqlConsole,
  mssql: mssqlConsole,
  oracledb: oracleConsole,
  clickhouse: clickhouseConsole,
  mongodb: mongoConsole,
  redis: redisConsole,
  snowflake: snowflakeConsole,
} satisfies { [K in AccountKind]?: Opens<K> };
export type ConsoleKind = keyof typeof consoles;
export const hasConsole = (kind: string): kind is ConsoleKind => kind in consoles;
/** Signs in, and stays there for whatever somebody wants to run. */
export const openConsole = (kind: ConsoleKind, settings: unknown, login: ConsoleLogin, road: Road): Promise<Console> =>
  (consoles[kind] as Opens<ConsoleKind>)(settings as never, login, road);

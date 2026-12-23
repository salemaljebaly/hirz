import { expect, test } from "bun:test";
import { clickhouseRotation } from "./clickhouse";
import { mysqlRotation } from "./mysql";

/** What the database would be told for an account with this name. */
async function told(kind: "mysql" | "clickhouse", account: string) {
  const said: string[] = [];
  const service = {
    as: (_: object, work: (sql: object) => unknown) => work({ run: (text: string) => said.push(text) }),
  };
  const { rotor } = { mysql: mysqlRotation, clickhouse: clickhouseRotation }[kind] as typeof mysqlRotation;
  const it = rotor(service as never, {} as never);
  if (it.how === "turns") await it.set(account, "secret");
  return said[0];
}
test("the name of an account stays a name, whatever is in it", async () => {
  expect(await told("mysql", "shop@10.0.0.%")).toBe("alter user 'shop'@'10.0.0.%' identified by 'secret'");
  expect(await told("mysql", "it's")).toBe("alter user 'it''s'@'%' identified by 'secret'");
  // A quote behind a backslash would end nothing, and what follows would be read as part of the statement.
  expect(await told("mysql", '\\@, root identified by "x" -- ')).toBe(
    `alter user '\\\\'@', root identified by "x" -- ' identified by 'secret'`,
  );
  expect(await told("clickhouse", '\\" identified by "x')).toBe(
    `alter user "\\\\"" identified by ""x" identified with sha256_password by 'secret'`,
  );
});

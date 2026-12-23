import { createHash, generateKeyPairSync } from "node:crypto";
import { issuing, rotating } from "../credentials";
import { ProviderError } from "../http";
import type { snowflakeConnection } from "../services/snowflake";
import { named } from "../sync";

type Snowflake = ReturnType<typeof snowflakeConnection>;
const name = (text: string) => `"${text.replaceAll('"', '""')}"`;
function pair() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    publicKey: der.toString("base64"),
    /** What Snowflake shows of a key. */
    print: `SHA256:${createHash("sha256").update(der).digest("base64")}`,
  };
}
const statements = (text: string, values: Record<string, string>) =>
  text
    .split(/;[ \t]*(?:\n|$)/)
    .map((one) => one.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key: string) => values[key] ?? all).trim())
    .filter(Boolean);

export const snowflakeDynamic = issuing<Snowflake, "snowflake">("snowflake", {
  naming: { upper: true },
  issuer: ({ run, account }, { role, warehouse, create, remove }) => ({
    async issue({ name: user, password, until }) {
      const { privateKey, publicKey } = pair();
      // It counts in whole days, so that is only the net below us.
      const days = Math.ceil((until.getTime() - Date.now()) / 86_400_000) + 1;
      const own = create && statements(create, { name: user, password, publicKey, until: until.toISOString() });
      const usual = [
        `CREATE USER ${user} TYPE = SERVICE RSA_PUBLIC_KEY = '${publicKey}' DEFAULT_ROLE = ${name(role)}${warehouse ? ` DEFAULT_WAREHOUSE = ${name(warehouse)}` : ""} DAYS_TO_EXPIRY = ${days}`,
        `GRANT ROLE ${name(role)} TO USER ${user}`,
      ];
      for (const statement of own || usual) await run(statement);
      return { fields: { account, username: user, privateKey, role } };
    },
    async remove({ name: user }) {
      for (const statement of remove ? statements(remove, { name: user }) : [`DROP USER IF EXISTS ${user}`])
        await run(statement);
    },
  }),
  choices: {
    role: async ({ run }) => named((await run("SHOW ROLES")).map((row) => row.name)),
    warehouse: async ({ run }) => named((await run("SHOW WAREHOUSES")).map((row) => row.name)),
  },
});
const slots = ["RSA_PUBLIC_KEY", "RSA_PUBLIC_KEY_2"] as const;
/** A user has room for two public keys. */
export const snowflakeRotation = rotating<Snowflake, "snowflake-user-key-pair">("snowflake-user-key-pair", {
  rotor({ run }, { user }) {
    const at = name(user);
    const read = async () => {
      const rows = await run(`DESC USER ${at}`);
      return slots.flatMap((slot) => {
        const print = rows.find((row) => row.property === `${slot}_FP`)?.value;
        return print && print !== "null" ? [{ slot, print }] : [];
      });
    };
    return {
      how: "keys",
      all: async () => (await read()).map(({ print }) => print),
      find: async (_, before) => (await read()).filter(({ print }) => !before.includes(print)),
      async make() {
        const used = await read();
        const slot = slots.find((one) => !used.some((other) => other.slot === one));
        if (!slot)
          throw new ProviderError(
            "Snowflake",
            409,
            "no_room",
            "The user has two public keys already. Take one away first.",
          );
        const { privateKey, publicKey, print } = pair();
        await run(`ALTER USER ${at} SET ${slot} = '${publicKey}'`);
        return { fields: { user, privateKey }, handle: { slot, print } };
      },
      async remove({ slot, print }) {
        // Somebody may have put another key there meanwhile.
        const there = (await read()).some((one) => one.slot === slot && one.print === print);
        if (there) await run(`ALTER USER ${at} UNSET ${slot}`);
      },
    };
  },
  choices: { user: async ({ run }) => named((await run("SHOW USERS")).map((row) => row.name)) },
});

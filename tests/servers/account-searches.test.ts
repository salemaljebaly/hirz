import { expect } from "bun:test";
import { findAccounts } from "@hirz/providers";
import { service } from "@hirz/providers/services";
import { databases } from "./databases";
import { real } from "./story";

/** The accounts of databases, as the databases themselves tell them. */
const planted = {
  mssql: { strong: ["sa"], service: [] },
  oracle: { strong: ["SYSTEM", "SYS"], service: ["SYSTEM", "SYS"] },
  "mongo-db": { strong: ["root"], service: [] },
};
for (const [kind, { strong, service: ofPrograms }] of Object.entries(planted))
  real(kind, async () => {
    const story = databases[kind as keyof typeof planted]!;
    const settings = await story.start();
    await story.prepare?.(settings);
    const from = story.connection;
    const there = service(from, settings as never, fetch, async (host, port) => ({ host, port }));
    const all = await findAccounts(from, there);
    const names = ["app_a", "app_b"].map((name) => (kind === "oracle" ? name.toUpperCase() : name));
    for (const name of names)
      expect(all.find((one) => one.name === name)).toMatchObject({ strong: false, enabled: true });
    for (const name of strong) expect(all.find((one) => one.name === name)).toMatchObject({ strong: true });
    const service_ = all.filter((one) => one.service).map(({ name }) => name);
    expect(service_).toEqual(expect.arrayContaining(ofPrograms));
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
    const mine = all.find(({ name }) => name === names[0])!;
    if (from !== "mongodb") expect(mine.changedAt).toBeInstanceOf(Date);
    if (from !== "mongodb") expect(Math.abs(mine.changedAt!.getTime() - Date.now())).toBeLessThan(86_400_000);
  });

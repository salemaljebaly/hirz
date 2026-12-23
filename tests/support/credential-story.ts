import { expect } from "bun:test";
import { contract, dynamicKinds, rotationKinds } from "@hirz/contracts";
import { leases, rotations } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { endLease, sweepLeases } from "../../apps/api/src/modules/dynamic/engine";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { refused } from "./server";
import type { KeyService } from "./services/credentials";
import { syncBench } from "./syncs";

type Fields = Record<string, string>;
/** Everything that has to be true for a service whose credentials are changed or made for a while. */
export async function credentialBench() {
  const bench = await syncBench();
  const { boss, project, road, server } = bench;
  const system = server.database.system;
  const connect = async (service: KeyService) => {
    road.use(service);
    return bench.connect(service);
  };
  let count = 0;
  return {
    stop: () => server.stop(),

    async rotates(service: KeyService) {
      const connection = await connect(service);
      const { kind, settings } = service.rotation!;
      const path = `/rotation-${++count}`;
      await boss.call(contract.folders.create, { project, body: { environment: "dev", path } });
      const { id, names } = await boss.call(contract.rotations.create, {
        project,
        body: { name: `${kind} ${count}`, kind, connection: connection.id, environment: "dev", path, settings },
      });
      expect(Object.keys(names).sort()).toEqual(Object.keys(rotationKinds[kind].fields).sort());
      const read = async (): Promise<Fields> => {
        const { items } = await boss.call(contract.secrets.list, {
          project,
          query: { environment: "dev", path, reveal: "true" },
        });
        const values = Object.fromEntries(items.map((item) => [item.name, item.value ?? ""]));
        return Object.fromEntries(Object.entries(names).map(([part, name]) => [part, values[name]!]));
      };
      const get = () => boss.call(contract.rotations.get, { project, rotation: id });
      const set = (what: Partial<typeof rotations.$inferInsert>) =>
        system.update(rotations).set(what).where(eq(rotations.id, id));
      const run = async () => {
        await runRotation(server.services, { id });
        return get();
      };
      const over = async () => {
        await set({ oldEndsAt: sql`case when old_ends_at is not null then now() end` as never });
        return run();
      };
      const rotate = (cut = false) => boss.call(contract.rotations.rotate, { project, rotation: id, body: { cut } });

      expect(await run()).toMatchObject({ problem: null, count: 1 });
      const first = await read();
      expect(service.works(first)).toBe(true);
      expect(await over()).toMatchObject({ state: "ready" });
      service.makeRoom?.();

      await rotate();
      expect(await run()).toMatchObject({ problem: null, state: "overlap", count: 2 });
      const second = await read();
      expect(second).not.toEqual(first);
      expect([first, second].map((fields) => service.works(fields))).toEqual([true, true]);
      service.makeRoom?.();
      expect(await over()).toMatchObject({ problem: null, state: "ready" });
      expect([first, second].map((fields) => service.works(fields))).toEqual([false, true]);

      // It was made, and nobody heard of it.
      await rotate();
      road.trouble = "lost";
      expect(await run()).toMatchObject({ state: "failing", count: 2 });
      expect(road.trouble as string).toBe("none");
      expect(service.works(await read())).toBe(true);
      await set({ nextTryAt: null });
      expect(await run()).toMatchObject({ problem: null, state: "overlap", count: 3 });
      expect(service.works(await read())).toBe(true);
      expect(service.count()).toBeLessThanOrEqual(2);

      // The service is away, and says no, and then all is well again.
      for (const trouble of ["down", "denied", "limited"] as const) {
        await rotate(true);
        road.trouble = trouble;
        expect((await run()).problem).toBeTruthy();
        expect(service.works(await read())).toBe(true);
        road.trouble = "none";
        await set({ nextTryAt: null });
        expect(await run()).toMatchObject({ problem: null, state: "ready" });
        expect(service.works(await read())).toBe(true);
      }
      await boss.call(contract.rotations.delete, { project, rotation: id });
      await runRotation(server.services, { id });
      expect(await system.$count(rotations, eq(rotations.id, id))).toBe(0);
      expect(service.works(await read())).toBe(true);
      expect(service.count()).toBeLessThanOrEqual(1);
    },

    async leases(service: KeyService) {
      const connection = await connect(service);
      const { kind, settings } = service.dynamic!;
      const name = `${kind}-${++count}`;
      const { id } = await boss.call(contract.dynamic.create, {
        project,
        body: { name, kind, connection: connection.id, environment: "dev", settings },
      });
      expect(service.count()).toBe(0);
      const lease = (seconds?: number) =>
        boss.call(contract.dynamic.lease, { project, dynamic: id, body: { seconds } });
      const fieldsOf = ({ fields }: Awaited<ReturnType<typeof lease>>) =>
        Object.fromEntries(Object.entries(fields).map(([part, { value }]) => [part, value]));
      const work = async () => {
        await system.update(leases).set({ nextTryAt: null, busyUntil: null });
        await sweepLeases(server.services);
        for (const row of await system.select({ id: leases.id }).from(leases)) await endLease(server.services, row);
      };

      const made = await lease();
      const fields = fieldsOf(made);
      const facts: { fields: readonly string[] } = dynamicKinds[kind] as never;
      for (const part of Object.keys(fields)) expect(facts.fields).toContain(part);
      expect(service.works(fields)).toBe(true);
      const other = fieldsOf(await lease());
      expect(other).not.toEqual(fields);
      expect(service.count()).toBe(2);
      if (made.renews) {
        const later = await boss.call(contract.dynamic.renew, { project, lease: made.id, body: { seconds: 7200 } });
        expect(Date.parse(later.expiresAt)).toBeGreaterThan(Date.parse(made.expiresAt));
        expect(service.works(fields)).toBe(true);
      }
      await boss.call(contract.dynamic.end, { project, lease: made.id, body: {} });
      expect([fields, other].map((one) => service.works(one))).toEqual([false, true]);
      expect(service.count()).toBe(1);

      road.trouble = "lost";
      expect((await refused(lease())).code).toBe("provider_unknown");
      await work();
      // Where a service gives tokens without names, one that nobody heard of lasts until its own end.
      const nameless = kind === "github" || kind === "oauth2";
      expect(service.count()).toBe(nameless ? 2 : 1);
      await boss.call(contract.dynamic.delete, { project, dynamic: id });
      await work();
      expect(service.count()).toBe(nameless ? 1 : 0);
      expect(service.works(other)).toBe(false);
    },

    /** A token without a way back: the lease lasts as long as the token, whatever is asked for. */
    async outlasts(service: KeyService) {
      const connection = await connect(service);
      const { kind, settings } = service.dynamic!;
      const { id } = await boss.call(contract.dynamic.create, {
        project,
        body: { name: `${kind}-${++count}`, kind, connection: connection.id, environment: "dev", settings },
      });
      const made = await boss.call(contract.dynamic.lease, { project, dynamic: id, body: { seconds: 900 } });
      expect(made.renews).toBe(false);
      const left = Date.parse(made.expiresAt) - Date.now();
      expect(left).toBeGreaterThan(800_000);
      expect(left).toBeLessThan(905_000);
      expect((await refused(boss.call(contract.dynamic.end, { project, lease: made.id, body: {} }))).code).toBe(
        "invalid_request",
      );
      await boss.call(contract.dynamic.delete, { project, dynamic: id });
      const [row] = await system.select().from(leases).where(eq(leases.id, made.id));
      expect(row?.expiresAt.toISOString()).toBe(made.expiresAt);
    },
  };
}

import type { Database } from "@hirz/db";
import { sql } from "drizzle-orm";
import type { Log } from "./log";

/**
 * Counts requests in memory and writes them down every few seconds, so
 * counting costs a request nothing. A process that is killed loses the last
 * seconds, in favour of the customer.
 */
export class Usage {
  #counts = new Map<string, number>();
  #timer: Timer;
  constructor(
    readonly system: Database,
    readonly log: Log,
    seconds = 10,
  ) {
    this.#timer = setInterval(() => void this.write(), seconds * 1000);
    this.#timer.unref();
  }
  add(orgId: string) {
    this.#counts.set(orgId, (this.#counts.get(orgId) ?? 0) + 1);
  }
  async write() {
    if (!this.#counts.size) return;
    const counts = this.#counts;
    this.#counts = new Map();
    // In one order everywhere, so two servers never wait for each other. An organisation may be gone by now.
    const rows = JSON.stringify([...counts].sort().map(([id, n]) => ({ id, n })));
    try {
      await this.system.execute(sql`insert into usage_days (org_id, day, requests)
        select r.id, (now() at time zone 'utc')::date, r.n from jsonb_to_recordset(${rows}::jsonb) as r(id uuid, n bigint)
        where exists (select from organizations o where o.id = r.id) order by 1
        on conflict (org_id, day) do update set requests = usage_days.requests + excluded.requests`);
    } catch (error) {
      for (const [id, n] of counts) this.#counts.set(id, (this.#counts.get(id) ?? 0) + n);
      this.log.warn("Usage could not be written down. It is kept and tried again", { error });
    }
  }
  async stop() {
    clearInterval(this.#timer);
    await this.write();
  }
}

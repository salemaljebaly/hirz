import { patience } from "@hirz/db";
import { Client } from "pg";
import type { Services } from "../../core/context";
import { eventsChannel } from "../../core/events";

type Wake = () => void;
/**
 * One connection listens for all who wait. What it hears is only "look
 * again": the events themselves are read from the table, so a lost
 * connection delays something and never loses it.
 */
export class Live {
  readonly #waiting = new Map<string, Set<Wake>>();
  #client: Client | undefined;
  #starting: Promise<void> | undefined;
  #stopped = false;
  constructor(readonly services: Pick<Services, "settings" | "log">) {}

  async #start() {
    const client = new Client({
      connectionString: this.services.settings.DATABASE_URL,
      options: "-c role=hirz_system",
      application_name: "hirz-live",
      ...patience,
    });
    const lost = () => {
      if (this.#client !== client) return;
      this.#client = undefined;
      this.#starting = undefined;
      for (const set of this.#waiting.values()) for (const wake of set) wake();
    };
    client.on("error", lost);
    client.on("end", lost);
    client.on("notification", ({ payload }) => {
      for (const wake of this.#waiting.get(payload ?? "") ?? []) wake();
    });
    this.#client = client;
    try {
      await client.connect();
      await client.query(`listen ${eventsChannel}`);
    } catch (error) {
      this.services.log.warn("Live events are read more slowly: the listening connection failed", { error });
      lost();
      await client.end().catch(() => {});
    }
  }
  /** Calls `wake` when something happened in the project, and sometimes for nothing. */
  async watch(projectId: string, wake: Wake): Promise<() => void> {
    if (!this.#stopped) this.#starting ??= this.#start();
    const set = this.#waiting.get(projectId) ?? new Set();
    this.#waiting.set(projectId, set.add(wake));
    await this.#starting;
    return () => {
      set.delete(wake);
      if (!set.size) this.#waiting.delete(projectId);
    };
  }
  /** Reconnects when the connection was lost. Cheap when it was not. */
  async ready() {
    if (!this.#stopped) await (this.#starting ??= this.#start());
  }
  async stop() {
    this.#stopped = true;
    const client = this.#client;
    this.#client = undefined;
    await client?.end().catch(() => {});
  }
}

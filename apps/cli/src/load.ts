import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ApiError, contract } from "@hirz/contracts";
import { open, seal, sha256 } from "@hirz/crypto";
import type { Context } from "./command";
import { exits, Stop } from "./output";
import { cacheFolder, forget, writePrivate } from "./store";

export type Loaded = {
  values: Record<string, string>;
  /** Which of them are files, and their names. Such a value is in base64. */
  files: Record<string, string>;
  etag: string;
  from: "server" | "cache";
};
export const defaultHours = 24;

/**
 * The values for a program. When the server cannot be reached, the last ones
 * are used for a limited time. They are kept encrypted under a key made from
 * the token: without the token the file opens nothing.
 */
export async function load(
  { call, server, project, place }: Pick<Context, "call" | "server" | "project" | "place">,
  hours: number,
  secret: string | undefined,
): Promise<Loaded> {
  const file = join(cacheFolder(), `${sha256(JSON.stringify([server, project, place, sha256(secret ?? "")]))}.sealed`);
  const key = Buffer.from(sha256(`hirz/offline/v1/${secret}`), "hex");
  const about = { use: "offline", server, project, environment: place.environment, path: place.path };
  try {
    const { items, etag } = await call(
      contract.secrets.list,
      { project, query: { ...place, reveal: true, resolve: true, personal: true } },
      { signal: AbortSignal.timeout(20_000) },
    );
    const values: Record<string, string> = {};
    const files: Record<string, string> = {};
    for (const { name, value, file } of items) {
      if (value === null) continue;
      values[name] = value;
      if (file) files[name] = file.name;
    }
    if (hours > 0 && secret)
      writePrivate(file, seal(key, 1, JSON.stringify({ at: Date.now(), etag, values, files }), about));
    return { values, files, etag, from: "server" };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const down = error.status === 0 || error.status >= 500;
    if (!down) {
      // Taking access away also ends what was kept here.
      if (error.status === 401 || error.status === 403 || error.status === 404) forget(file);
      throw error;
    }
    if (hours <= 0 || !secret || !existsSync(file)) throw error;
    const kept = JSON.parse(open(key, readFileSync(file), about).toString()) as {
      at: number;
      etag: string;
      values: Record<string, string>;
      files?: Record<string, string>;
    };
    // Turning the clock back must not make old values young again.
    const age = Date.now() - Math.max(kept.at, 0);
    if (age > hours * 3_600_000 || age < -60_000 || statSync(file).mtimeMs > Date.now() + 60_000) {
      forget(file);
      throw new Stop(
        `The server cannot be reached, and the kept values are older than ${hours} hours.`,
        "kept_values_ended",
        exits.unavailable,
      );
    }
    return { values: kept.values, files: kept.files ?? {}, etag: kept.etag, from: "cache" };
  }
}

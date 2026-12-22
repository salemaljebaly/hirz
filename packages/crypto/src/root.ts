import { type Context, open, seal } from "./seal";

/** What holds the root key. A cloud key service never lets the key itself out. */
export interface RootKey {
  /** Stored next to each wrapped key, so a change of root key can be resumed. */
  readonly id: string;
  wrap(key: Buffer, context: Context): Promise<Buffer>;
  unwrap(wrapped: Buffer, context: Context): Promise<Buffer>;
}

export class WeakRootKey extends Error {
  override name = "WeakRootKey";
}

/** Reads a root key written as 64 hex characters or as base64 of 32 bytes. */
export function parseRootKey(text: string | undefined): Buffer {
  const value = text?.trim() ?? "";
  if (!value) throw new WeakRootKey("The root key is missing. Make one with `openssl rand -hex 32`.");
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new WeakRootKey("The root key has to be 32 random bytes, written as hex or base64.");
  }
  // A key typed by a person or copied from an example repeats itself.
  if (new Set(key).size < 16) {
    throw new WeakRootKey("The root key is not random. Make one with `openssl rand -hex 32`.");
  }
  return key;
}

export function localRootKey(key: Buffer, id: string): RootKey {
  return {
    id,
    wrap: async (inner, context) => seal(key, 1, inner, { ...context, use: "wrap" }),
    unwrap: async (wrapped, context) => open(key, wrapped, { ...context, use: "wrap" }),
  };
}

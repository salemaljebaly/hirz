import { type Context, newKey, open, type RootKey, seal, sha256 } from "@hirz/crypto";
import { aws, awsKeysHere } from "./aws";
import { azureHere } from "./azure";
import { gcp, gcpHere } from "./gcp";
import { ask, type Environment, type Fetch, ProviderError, soon } from "./http";

/** Encrypts and decrypts 32 bytes inside a key service. The key it uses never leaves it. */
type Service = { encrypt(key: Buffer): Promise<Buffer>; decrypt(sealed: Buffer): Promise<Buffer> };

/** The text after the first colon says which key. */
const services: Record<string, (key: string, env: Environment, send: Fetch, endpoint?: string) => Service> = {
  aws(key, env, send, endpoint) {
    const region = key.split(":")[3] || env.AWS_REGION;
    if (!region) throw new Error("Give the whole ARN of the AWS key, or set AWS_REGION.");
    const kms = aws({
      keys: awsKeysHere(env, region, send),
      region,
      service: "kms",
      endpoint: endpoint ?? env.AWS_ENDPOINT_URL_KMS ?? env.AWS_ENDPOINT_URL,
      send,
    });
    const call = async (action: string, body: object, field: string) =>
      Buffer.from(
        (await kms.json<Record<string, string>>(`TrentService.${action}`, { KeyId: key, ...body }))[field]!,
        "base64",
      );
    return {
      encrypt: (plain) => call("Encrypt", { Plaintext: plain.toString("base64") }, "CiphertextBlob"),
      decrypt: (sealed) => call("Decrypt", { CiphertextBlob: sealed.toString("base64") }, "Plaintext"),
    };
  },
  gcp(key, env, send, endpoint) {
    const call = gcp(gcpHere(env, send), `${endpoint ?? "https://cloudkms.googleapis.com"}/v1/${key}`, send);
    return {
      encrypt: async (plain) =>
        Buffer.from(
          (await call<{ ciphertext: string }>("POST", ":encrypt", { plaintext: plain.toString("base64") })).ciphertext,
          "base64",
        ),
      decrypt: async (sealed) =>
        Buffer.from(
          (await call<{ plaintext: string }>("POST", ":decrypt", { ciphertext: sealed.toString("base64") })).plaintext,
          "base64",
        ),
    };
  },
  azure(key, env, send, endpoint) {
    const bearer = azureHere(env, "https://vault.azure.net", send);
    const call = async (kid: string, action: string, value: Buffer) =>
      ask<{ kid: string; value: string }>("Azure", async () =>
        send(`${endpoint ? kid.replace(/^https:\/\/[^/]+/, endpoint) : kid}/${action}?api-version=7.4`, {
          method: "POST",
          headers: { authorization: `Bearer ${(await bearer()).token}`, "content-type": "application/json" },
          body: JSON.stringify({ alg: "RSA-OAEP-256", value: value.toString("base64url") }),
          signal: soon(),
        }),
      );
    return {
      // The answer names the version that was used. It is kept, because an old key opens only with its own version.
      async encrypt(plain) {
        const { kid, value } = await call(key, "wrapkey", plain);
        return Buffer.from(JSON.stringify([kid, value]));
      },
      async decrypt(sealed) {
        const [kid, value] = JSON.parse(sealed.toString()) as [string, string];
        if (new URL(kid).origin !== new URL(key).origin) throw new Error("This key was wrapped in another vault.");
        return Buffer.from((await call(kid, "unwrapkey", Buffer.from(value, "base64url"))).value, "base64url");
      },
    };
  },
  /** A program of yours, for a hardware module or anything else: `program wrap` and `program unwrap`, base64 in and out. */
  exec(program, env) {
    const run = async (action: string, input: Buffer) => {
      const failed = (code: string) =>
        new ProviderError("The key program", 0, code, `The key program could not ${action} a key.`);
      let child: Bun.Subprocess<Uint8Array, "pipe", "inherit">;
      try {
        child = Bun.spawn([program, action], {
          stdin: Buffer.from(input.toString("base64")),
          env,
          stdout: "pipe",
          stderr: "inherit",
          timeout: 15_000,
        });
      } catch {
        throw failed("not_started");
      }
      const text = await new Response(child.stdout).text();
      if (await child.exited) throw failed("failed");
      return Buffer.from(text.trim(), "base64");
    };
    return { encrypt: (plain) => run("wrap", plain), decrypt: (sealed) => run("unwrap", sealed) };
  },
};

/**
 * A root key that lives in a key service. The service seals a fresh key each
 * time, and that key seals ours together with its place, so every service
 * binds the place in the same way, also those that cannot do it themselves.
 */
export function serviceRootKey(
  name: string,
  env: Environment,
  options: { send?: Fetch; endpoint?: string | undefined } = {},
): RootKey {
  const at = name.indexOf(":");
  const make = services[name.slice(0, at)];
  if (!make)
    throw new Error(
      `HIRZ_ROOT_KEY_SERVICE has to start with one of: ${Object.keys(services).join(", ")}, then a colon and the key.`,
    );
  const service = make(name.slice(at + 1), env, options.send ?? fetch, options.endpoint);
  const bound = (context: Context): Context => ({ ...context, use: "wrap" });
  return {
    id: `${name.slice(0, at)}:${sha256(name).slice(0, 12)}`,
    async wrap(key, context) {
      const own = newKey();
      const outer = await service.encrypt(own);
      const size = Buffer.alloc(2);
      size.writeUInt16BE(outer.length);
      return Buffer.concat([size, outer, seal(own, 1, key, bound(context))]);
    },
    async unwrap(wrapped, context) {
      const end = 2 + wrapped.readUInt16BE(0);
      const own = await service.decrypt(wrapped.subarray(2, end));
      return open(own, wrapped.subarray(end), bound(context));
    },
  };
}

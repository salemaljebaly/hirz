import { createCipheriv, createDecipheriv, createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, orNone, ProviderError, part, rest, slashless } from "../http";
import { allAtOnce, named, syncing } from "../sync";

const hash = (text: string) => createHash("sha256").update(text).digest("base64");
export function chefConnection(settings: ConnectionSettings<"chef">, send: Fetch) {
  const { url, user, privateKey, bagSecret } = settings;
  const key = createPrivateKey(privateKey);
  /** Chef has no token. Every request is signed, version 1.3. */
  const signed: Fetch = (input, init = {}) => {
    const body = hash((init.body as string | undefined) ?? "");
    const time = `${new Date().toISOString().slice(0, 19)}Z`;
    const text = [
      `Method:${init.method ?? "GET"}`,
      `Path:${new URL(input as string).pathname}`,
      `X-Ops-Content-Hash:${body}`,
      "X-Ops-Sign:version=1.3",
      `X-Ops-Timestamp:${time}`,
      `X-Ops-UserId:${user}`,
      "X-Ops-Server-API-Version:1",
    ].join("\n");
    const signature = sign("sha256", Buffer.from(text), key)
      .toString("base64")
      .match(/.{1,60}/g)!;
    const headers = {
      ...(init.headers as Record<string, string>),
      "x-chef-version": "18.0.0",
      "x-ops-content-hash": body,
      "x-ops-server-api-version": "1",
      "x-ops-sign": "algorithm=sha256;version=1.3",
      "x-ops-timestamp": time,
      "x-ops-userid": user,
      ...Object.fromEntries(signature.map((line, i) => [`x-ops-authorization-${i + 1}`, line])),
    };
    return send(input, { ...init, headers });
  };
  const api = rest("Chef", slashless(url), {}, signed);
  const bags = async () => Object.keys(await api<Record<string, string>>("GET", "/data"));
  return {
    api,
    bags,
    bagKey: bagSecret ? createHash("sha256").update(bagSecret).digest() : undefined,
    async check() {
      await bags();
      return user;
    },
  };
}
export type Chef = ReturnType<typeof chefConnection>;
type Box = { encrypted_data: string; iv: string; auth_tag: string; version: 3; cipher: "aes-256-gcm" };
export const isBox = (value: unknown): value is Box =>
  !!value && typeof value === "object" && "encrypted_data" in value && "auth_tag" in value;

/** The way `knife data bag --secret` writes a value, version 3. */
export function closeBag(key: Buffer, value: string): Box {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const text = Buffer.concat([cipher.update(JSON.stringify({ json_wrapper: value })), cipher.final()]);
  const write = (bytes: Buffer) => `${bytes.toString("base64")}\n`;
  return {
    encrypted_data: write(text),
    iv: write(iv),
    auth_tag: write(cipher.getAuthTag()),
    version: 3,
    cipher: "aes-256-gcm",
  };
}
export function openBag(key: Buffer, { encrypted_data, iv, auth_tag }: Box): string {
  const read = (text: string) => Buffer.from(text, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, read(iv), { authTagLength: 16 });
  cipher.setAuthTag(read(auth_tag));
  const text = Buffer.concat([cipher.update(read(encrypted_data)), cipher.final()]).toString();
  const { json_wrapper: value } = JSON.parse(text);
  return typeof value === "string" ? value : JSON.stringify(value);
}

export const chefSync = syncing<Chef, "chef">("chef", {
  place({ api, bagKey }, { bag, item, encrypted }) {
    const base = `/data/${part(bag)}`;
    let isNew = true;
    const needKey = () => {
      if (!bagKey)
        throw new ProviderError(
          "Chef",
          400,
          "no_secret",
          "The connection has no shared secret for encrypted data bags.",
        );
      return bagKey;
    };
    const plain = (value: unknown) => {
      if (isBox(value)) {
        try {
          return openBag(needKey(), value);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          throw new ProviderError("Chef", 400, "wrong_secret", "The shared secret does not open this data bag.");
        }
      }
      return typeof value === "string" ? value : JSON.stringify(value);
    };
    return allAtOnce(
      async () => {
        const found = await orNone(api<Record<string, unknown>>("GET", `${base}/${part(item)}`));
        isNew = !found;
        const { id: _, chef_type: __, data_bag: ___, ...values } = found ?? {};
        return Object.entries(values).map(([key, value]) => ({ key, value: plain(value) }));
      },
      (next) => {
        const key = encrypted ? needKey() : undefined;
        const values = [...next].map(([name, value]) => [name, key ? closeBag(key, value) : value]);
        const body = { ...Object.fromEntries(values), id: item };
        return isNew ? api("POST", base, body) : api("PUT", `${base}/${part(item)}`, body);
      },
    );
  },
  choices: { bag: async ({ bags }) => named(await bags()) },
});

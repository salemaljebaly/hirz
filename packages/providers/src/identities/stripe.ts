import { generateKeyPairSync } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { compactDecrypt } from "jose";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest } from "../http";
import { pages } from "../sync";

export function stripeConnection({ key, account }: ConnectionSettings<"stripe">, send: Fetch) {
  const as = (key: string) =>
    rest(
      "Stripe",
      "https://api.stripe.com",
      { ...bearer(key), "stripe-version": "2026-11-18.preview", ...(account && { "stripe-context": account }) },
      send,
    );
  const api = as(key);
  return {
    api,
    as,
    async check() {
      await api("GET", "/v2/iam/api_keys?limit=1");
      return account ?? (key.includes("_test_") ? "Stripe, test mode" : "Stripe");
    },
  };
}
type Stripe = ReturnType<typeof stripeConnection>;

type Key = {
  id: string;
  name: string;
  status?: string;
  secret_key?: { token?: string; encrypted_secret?: { ciphertext: string } };
};
export const stripeRotation = rotating<Stripe, "stripe-api-key">("stripe-api-key", {
  rotor: ({ api }, { permissions }) => ({
    how: "keys",
    async find(name) {
      const all = await pages<Key, string>(async (next = "/v2/iam/api_keys?limit=100") => {
        const { data, next_page_url } = await api("GET", next);
        return { items: data, next: next_page_url };
      });
      return all.filter((one) => one.name === name && one.status !== "expired").map(({ id }) => ({ id }));
    },
    async make(name) {
      // Stripe sends a live key only in a form that nobody but us can read.
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const data = publicKey.export({ type: "spki", format: "pem" });
      const { id, secret_key } = await api<Key>("POST", "/v2/iam/api_keys", {
        type: "secret_key",
        name,
        note: "Made by Hirz",
        permissions,
        public_key: { pem_key: { data, algorithm: "RSA" } },
      });
      const hidden = secret_key?.encrypted_secret?.ciphertext;
      const apiKey = hidden
        ? new TextDecoder().decode((await compactDecrypt(hidden, privateKey)).plaintext)
        : secret_key!.token!;
      return { fields: { apiKey }, handle: { id } };
    },
    remove: ({ id }) => orNone(api("POST", `/v2/iam/api_keys/${part(String(id))}/expire`, {})),
  }),
});

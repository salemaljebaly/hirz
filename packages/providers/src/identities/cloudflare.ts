import { createHash } from "node:crypto";
import { type Keys, rotating } from "../credentials";
import { orNone, ProviderError, part } from "../http";
import type { cloudflareConnection } from "../services/cloudflare";
import { type Choice, named } from "../sync";

type Cloudflare = ReturnType<typeof cloudflareConnection>;
type Token = { id: string; name: string; value: string; policies: object[]; condition?: object };
/** Tokens of the account, so they do not hang on a person. */
const tokens = (
  { api, all, verify }: Cloudflare,
  rights: () => Promise<object>,
  fields: (made: Token) => Record<string, string>,
): Keys => ({
  how: "keys",
  find: async (name) => (await all<Token>("/tokens")).filter((one) => one.name === name).map(({ id }) => ({ id })),
  async make(name) {
    const made = await api<Token>("POST", "/tokens", { name, ...(await rights()) });
    // Whether it works is seen now, while the token itself is still at hand.
    await verify(made.value);
    return { fields: fields(made), handle: { id: made.id } };
  },
  remove: ({ id }) => orNone(api("DELETE", `/tokens/${part(String(id))}`)),
});
export const cloudflareTokenRotation = rotating<Cloudflare, "cloudflare-api-token">("cloudflare-api-token", {
  rotor: (service, { like }) =>
    tokens(
      service,
      async () => {
        const { policies, condition } = await service.api<Token>("GET", `/tokens/${part(like)}`);
        return { policies, ...(condition && { condition }) };
      },
      ({ value }) => ({ token: value }),
    ),
  choices: {
    like: async ({ all }) =>
      (await all<Token>("/tokens"))
        .filter(({ name }) => !name.startsWith("hirz_"))
        .map(({ id, name }): Choice => ({ value: id, label: name })),
  },
});
export const r2Rotation = rotating<Cloudflare, "cloudflare-r2-access-key">("cloudflare-r2-access-key", {
  rotor: (service, { buckets, rights, jurisdiction }) =>
    tokens(
      service,
      async () => {
        const wanted = `Workers R2 Storage ${buckets.length ? "Bucket Item " : ""}${rights === "read" ? "Read" : "Write"}`;
        const groups = await service.api<{ id: string; name: string }[]>("GET", "/tokens/permission_groups");
        const group = groups.find(({ name }) => name === wanted);
        if (!group)
          throw new ProviderError("Cloudflare", 404, "no_group", `Cloudflare has no rights called ${wanted}.`);
        const { account } = service;
        const on = buckets.length
          ? buckets.map((bucket) => `com.cloudflare.edge.r2.bucket.${account}_${jurisdiction}_${bucket}`)
          : [`com.cloudflare.api.account.${account}`];
        const resources = Object.fromEntries(on.map((one) => [one, "*"]));
        return { policies: [{ effect: "allow", resources, permission_groups: [{ id: group.id }] }] };
      },
      // This is how R2 makes a key for S3 out of a token.
      ({ id, value }) => ({ accessKeyId: id, secretAccessKey: createHash("sha256").update(value).digest("hex") }),
    ),
  choices: {
    buckets: async ({ api }) => {
      const { buckets } = await api<{ buckets: { name: string }[] }>("GET", "/r2/buckets?per_page=1000");
      return named(buckets.map(({ name }) => name));
    },
  },
});

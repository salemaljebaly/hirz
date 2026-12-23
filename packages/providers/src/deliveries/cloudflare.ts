import { orNone, ProviderError, part } from "../http";
import type { Cloudflare } from "../services/cloudflare";
import { pages } from "../sync";
import { type Bundle, delivering, until, whole } from "./delivery";

const title = "Cloudflare";
type Custom = { id: string; status: string; expires_on?: string; hosts?: string[] };
type Answer<T> = { result: T };
export const cloudflareDelivery = delivering<Cloudflare, "cloudflare-custom-certificate">(
  "cloudflare-custom-certificate",
  {
    to({ zones: api }, { zone, bundle: bundle_method }) {
      const base = `/zones/${part(zone)}/custom_certificates`;
      const list = () =>
        pages<Custom, number>(async (page = 1) => {
          const { result } = await api<Answer<Custom[]>>("GET", `${base}?per_page=50&page=${page}`);
          return { items: result, next: result.length === 50 ? page + 1 : null };
        });
      const get = async (id: unknown) =>
        (await orNone(api<Answer<Custom>>("GET", `${base}/${part(String(id))}`)))?.result;
      const isThis = (one: Custom, { endsAt }: Bundle) =>
        !!one.expires_on && Math.abs(Date.parse(one.expires_on) - endsAt.getTime()) < 2000;
      const bodyOf = (bundle: Bundle) => ({ certificate: whole(bundle), private_key: bundle.key, bundle_method });
      return {
        async serving(last) {
          const one = last && (await get(last.id));
          if (one?.status !== "active") return;
          return { name: one.hosts?.join(", "), endsAt: one.expires_on ? new Date(one.expires_on) : undefined };
        },
        async put(bundle, last) {
          // Cloudflare may give it another id when it takes the place of the old one, so an answer that got lost matters.
          const old = last && (await get(last.id));
          const there = old ? undefined : (await list()).find((one) => isThis(one, bundle));
          const next = old
            ? last.print === bundle.fingerprint && isThis(old, bundle)
              ? old
              : (await api<Answer<Custom>>("PATCH", `${base}/${old.id}`, bodyOf(bundle))).result
            : (there ?? (await api<Answer<Custom>>("POST", base, bodyOf(bundle))).result);
          await until(title, 120, async () => {
            const now = await get(next.id);
            if (now?.status === "active") return true;
            if (!now || now.status === "pending" || now.status === "initializing") return;
            throw new ProviderError(title, 400, now.status, `${title} did not take it: ${now.status}.`);
          });
          return { id: next.id, print: bundle.fingerprint };
        },
      };
    },
    choices: {
      zone: async ({ zones: api, account }) => {
        type Zone = { id: string; name: string };
        const all = await pages<Zone, number>(async (page = 1) => {
          const { result } = await api<Answer<Zone[]>>(
            "GET",
            `/zones?account.id=${part(account)}&per_page=50&page=${page}`,
          );
          return { items: result, next: result.length === 50 ? page + 1 : null };
        });
        return all.map(({ id, name }) => ({ value: id, label: name }));
      },
    },
  },
);

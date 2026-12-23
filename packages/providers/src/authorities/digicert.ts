import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, orNone, ProviderError, part, rest } from "../http";
import { type DnsRecord, mainName, type Orders, ordering, type Progress, pemsIn } from "./authority";

const title = "DigiCert";
export function digicertConnection({ apiKey, url }: ConnectionSettings<"digicert">, send: Fetch) {
  const api = rest(title, `${url}/services/v2`, { "x-dc-devkey": apiKey }, send);
  return { api, check: async () => (await api("GET", "/user/me")).account.name as string };
}
type Digicert = ReturnType<typeof digicertConnection>;
type Domain = { id: number; name: string; dns_name?: string; dcv_token?: { token?: string } };
type Placed = { id: number; certificate_id?: number; domains?: Domain[]; dcv_random_value?: string };
type Order = { status: string; certificate?: { id?: number }; domains?: Domain[] };
const text = (response: Response) => response.text();
/** What a request can come to that never ends in a certificate. */
const over = ["rejected", "canceled", "revoked", "expired"];

export const digicertOrders = ordering<Digicert, "digicert">("digicert", {
  orders({ api }, { product, organization, authority }): Orders {
    const isPrivate = product.startsWith("private_");
    const recordsOf = (domains: Domain[]): DnsRecord[] =>
      domains.flatMap(({ name, dcv_token }) =>
        dcv_token?.token ? [{ name: `_dnsauth.${name}`, type: "TXT", value: dcv_token.token }] : [],
      );
    return {
      async order(wish) {
        const { token, request, names, days } = wish;
        const placed = await api<Placed>("POST", `/order/certificate/${part(product)}`, {
          certificate: {
            ...{ common_name: mainName(wish), dns_names: names, csr: request, signature_hash: "sha256" },
            ...(authority && { ca_cert_id: authority }),
          },
          organization: { id: Number(organization) },
          order_validity: { days },
          ...{ alternative_order_id: token, skip_approval: true, disable_renewal_notifications: true },
          ...(!isPrivate && { dcv_method: "dns-txt-token" }),
        });
        const domains = (placed.domains ?? []).map((one) => ({
          ...one,
          dcv_token: one.dcv_token ?? { token: placed.dcv_random_value },
        }));
        return { state: "waiting", reference: { order: placed.id, records: recordsOf(domains) }, soon: true };
      },
      async find({ token }) {
        const answer = await orNone(api<{ orders?: { order_id: number }[] }>("GET", `/order/alternate/${token}`));
        const found = answer?.orders?.[0];
        return found && { state: "waiting", reference: { order: found.order_id }, soon: true };
      },
      async look(_, reference, publish): Promise<Progress> {
        const at = `/order/certificate/${reference.order}`;
        const order = await api<Order>("GET", at);
        if (order.status === "issued") {
          const pem = await api("GET", `/certificate/${order.certificate!.id}/download/format/pem_all`, undefined, {
            headers: { accept: "*/*" },
            read: text,
          });
          return { state: "done", reference: { ...reference, certificate: order.certificate!.id }, pems: pemsIn(pem) };
        }
        if (over.includes(order.status))
          return { state: "refused", problem: `${title} says that this order is ${order.status}.` };
        let records = reference.records as DnsRecord[] | undefined;
        if (!records) {
          // The answer with the words for DNS got lost, so there are new ones.
          const fresh = await Promise.all(
            (isPrivate ? [] : (order.domains ?? [])).map(async (one) => ({
              ...one,
              dcv_token: await api<{ token: string }>("POST", `/domain/${one.id}/dcv/token`).catch((error) => {
                if (error instanceof ProviderError && error.status === 400) return {};
                throw error;
              }),
            })),
          );
          records = recordsOf(fresh);
        }
        const next = { ...reference, records };
        if (!records.length || !(await publish(records))) return { state: "waiting", reference: next };
        // Until it has seen every record it says so, and by itself it looks again only after a while.
        const seen = await api("PUT", `${at}/check-dcv`, {}).then(
          () => true,
          (error) => {
            if (error instanceof ProviderError && error.status === 400) return false;
            throw error;
          },
        );
        return { state: "waiting", reference: next, soon: seen };
      },
      async revoke({ reference, serial }, reason) {
        try {
          await api("PUT", `/certificate/${reference.certificate ?? serial}/revoke`, {
            revocation_reason: reason === "privilegeWithdrawn" ? "unspecified" : reason,
            skip_approval: true,
          });
        } catch (error) {
          const { status } = await api<Order>("GET", `/order/certificate/${reference.order}`);
          if (status !== "revoked") throw error;
        }
      },
    };
  },
  choices: {
    product: async ({ api }) => {
      const { products = [] } = await api<{ products?: { name_id: string; name: string; type?: string }[] }>(
        "GET",
        "/product",
      );
      return products
        .filter(({ name_id }) => !/code|client|document|class|grid|vmc|smime/.test(name_id))
        .map(({ name_id, name }) => ({ value: name_id, label: name }));
    },
    organization: async ({ api }) => {
      const { organizations = [] } = await api<{ organizations?: { id: number; name: string }[] }>(
        "GET",
        "/organization?limit=1000",
      );
      return organizations.map(({ id, name }) => ({ value: String(id), label: name }));
    },
  },
});

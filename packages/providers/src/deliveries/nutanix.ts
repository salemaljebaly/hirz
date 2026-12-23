import type { ConnectionSettings } from "@hirz/contracts";
import { basic, type Fetch, orNone, ProviderError, part, rest, slashless, trusting } from "../http";
import { pages } from "../sync";
import { base64, delivering, until } from "./delivery";

const title = "Nutanix";
export function nutanixConnection(settings: ConnectionSettings<"nutanix">, send: Fetch) {
  const { url, apiKey, user, password, ca } = settings;
  const headers = apiKey ? { "x-ntnx-api-key": apiKey } : basic(user!, password!);
  const api = rest(title, `${slashless(url)}/api`, headers, trusting(send, ca));
  type Cluster = { extId: string; name: string };
  const clusters = () =>
    pages<Cluster, number>(async (page = 0) => {
      const { data = [] } = await api<{ data?: Cluster[] }>(
        "GET",
        `/clustermgmt/v4.2/config/clusters?$page=${page}&$limit=100`,
      );
      return { items: data, next: data.length === 100 ? page + 1 : null };
    });
  return {
    api,
    clusters,
    async check() {
      await api("GET", "/clustermgmt/v4.2/config/clusters?$page=0&$limit=1");
      return user ?? title;
    },
  };
}
type Nutanix = ReturnType<typeof nutanixConnection>;
const kinds: Record<string, string> = {
  "rsa-2048": "RSA_2048",
  "rsa-4096": "RSA_4096",
  "ecdsa-p256": "ECDSA_256",
  "ecdsa-p384": "ECDSA_384",
};
type There = { publicCertificate?: string };
const textOf = (value: string) => (value.includes("-----") ? value : Buffer.from(value, "base64").toString());
export const nutanixDelivery = delivering<Nutanix, "nutanix-prism-central">("nutanix-prism-central", {
  to({ api }, { cluster }) {
    const path = `/clustermgmt/v4.2/config/clusters/${part(cluster)}/ssl-certificate`;
    const read = () =>
      orNone(
        api<{ mark: string | null; now: There | undefined }>("GET", path, undefined, {
          read: async (response) => ({
            mark: response.headers.get("etag"),
            now: ((await response.json()) as { data?: There }).data,
          }),
        }),
      );
    return {
      async serving(last) {
        const text = (await read())?.now?.publicCertificate;
        if (text) return { pem: textOf(text) };
        return last && { ours: true };
      },
      async put(bundle) {
        const mark = (await read())?.mark;
        const body = {
          privateKeyAlgorithm: kinds[bundle.keyKind],
          publicCertificate: base64(bundle.certificate),
          privateKey: base64(bundle.key),
          ...(bundle.chain && { caChain: base64(bundle.chain) }),
        };
        const { data } = await api<{ data: { extId: string } }>("PUT", path, body, {
          headers: { "ntnx-request-id": crypto.randomUUID(), ...(mark && { "if-match": mark }) },
        });
        await until(title, 300, async () => {
          type Task = { data: { status: string } };
          const task = await api<Task>("GET", `/prism/v4.2/config/tasks/${part(data.extId)}`).catch((error) => {
            // Its web server begins anew with the new certificate, and is away for some seconds.
            if (error instanceof ProviderError && error.mayPass) return undefined;
            throw error;
          });
          const status = task?.data.status;
          if (status === "SUCCEEDED") return true;
          if (status === "FAILED" || status === "CANCELED")
            throw new ProviderError(title, 400, status, `${title} did not take it: ${status}.`);
          return;
        });
        return { cluster };
      },
    };
  },
  choices: {
    cluster: async ({ clusters }) => (await clusters()).map(({ extId, name }) => ({ value: extId, label: name })),
  },
});

import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { bearer, type Fetch, orNone, ProviderError, part, rest, slashless, trusting } from "../http";
import { type Lying, named, pemsOf } from "../sync";

type Secret = { metadata: { namespace: string; name: string }; data?: Record<string, string> };
export function kubernetesConnection({ url, token, ca }: ConnectionSettings<"kubernetes">, send: Fetch) {
  const api = rest("Kubernetes", slashless(url), bearer(token), trusting(send, ca));
  return {
    api,
    url: slashless(url),
    ca,
    async certificates({ namespaces = [], everySecret = false }: { namespaces?: string[]; everySecret?: boolean }) {
      const found: Lying[] = [];
      const denied: string[] = [];
      const kind = everySecret ? "" : `&fieldSelector=${encodeURIComponent("type=kubernetes.io/tls")}`;
      for (const namespace of namespaces.length ? namespaces : [""]) {
        const at = namespace ? `/api/v1/namespaces/${part(namespace)}/secrets` : "/api/v1/secrets";
        try {
          for (let next = ""; ; ) {
            const { items, metadata } = await api("GET", `${at}?limit=200${kind}&continue=${encodeURIComponent(next)}`);
            // The answer has private keys in it, too. They end here.
            for (const { metadata: own, data = {} } of items as Secret[]) {
              for (const [name, value] of Object.entries(data)) {
                if (!everySecret && name !== "tls.crt") continue;
                const pems = pemsOf(Buffer.from(value, "base64").toString("latin1"));
                const field = name === "tls.crt" ? "" : `/${name}`;
                if (pems.length) found.push({ place: `${own.namespace}/${own.name}${field}`, pems });
              }
            }
            next = metadata.continue ?? "";
            if (!next) break;
          }
        } catch (error) {
          if (!namespace || !(error instanceof ProviderError && error.denied)) throw error;
          denied.push(namespace);
        }
      }
      return { found, ...(denied.length && { problem: `It may not read Secrets in ${denied.join(", ")}.` }) };
    },
    async check() {
      const review = { apiVersion: "authentication.k8s.io/v1", kind: "SelfSubjectReview" };
      const answer = await api("POST", "/apis/authentication.k8s.io/v1/selfsubjectreviews", review);
      return answer.status.userInfo.username as string;
    },
  };
}
type Kubernetes = ReturnType<typeof kubernetesConnection>;

const labels = { "app.kubernetes.io/managed-by": "hirz" };
export const kubernetesDynamic = issuing<Kubernetes, "kubernetes">("kubernetes", {
  naming: { dash: true },
  issuer({ api, url, ca }, { namespace, account, role, audiences }) {
    const core = `/api/v1/namespaces/${part(namespace)}`;
    const bindings = `/apis/rbac.authorization.k8s.io/v1/namespaces/${part(namespace)}/rolebindings`;
    return {
      async issue({ name, until }) {
        const who = account ?? name;
        const metadata = { name, labels };
        if (role) {
          await api("POST", `${core}/serviceaccounts`, { metadata });
          const [kind, one] = role.includes("/") ? role.split("/", 2) : ["Role", role];
          await api("POST", bindings, {
            metadata,
            roleRef: { apiGroup: "rbac.authorization.k8s.io", kind, name: one },
            subjects: [{ kind: "ServiceAccount", name, namespace }],
          });
        }
        // The token hangs on this object, so deleting the object ends the token.
        const anchor = await api("POST", `${core}/secrets`, { metadata, type: "Opaque" });
        const expirationSeconds = Math.max(600, Math.ceil((until.getTime() - Date.now()) / 1000));
        const { status } = await api("POST", `${core}/serviceaccounts/${part(who)}/token`, {
          apiVersion: "authentication.k8s.io/v1",
          kind: "TokenRequest",
          spec: {
            expirationSeconds,
            ...(audiences.length && { audiences }),
            boundObjectRef: { apiVersion: "v1", kind: "Secret", name, uid: anchor.metadata.uid },
          },
        });
        const fields = { url, namespace, account: who, token: status.token as string, ...(ca && { ca }) };
        return { fields, until: new Date(status.expirationTimestamp) };
      },
      async remove({ name }) {
        await orNone(api("DELETE", `${core}/secrets/${part(name)}`));
        await orNone(api("DELETE", `${bindings}/${part(name)}`));
        // One that was there before us has another name.
        await orNone(api("DELETE", `${core}/serviceaccounts/${part(name)}`));
      },
    };
  },
  choices: {
    namespace: async ({ api }) =>
      named((await api("GET", "/api/v1/namespaces")).items.map((one: any) => one.metadata.name)),
    account: async ({ api }, { namespace = "default" }) =>
      named(
        (await api("GET", `/api/v1/namespaces/${part(namespace)}/serviceaccounts`)).items.map(
          (one: any) => one.metadata.name,
        ),
      ),
  },
});

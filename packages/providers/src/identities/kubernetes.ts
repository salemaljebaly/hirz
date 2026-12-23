import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { bearer, type Fetch, orNone, part, rest, slashless, trusting } from "../http";
import { named } from "../sync";

export function kubernetesConnection({ url, token, ca }: ConnectionSettings<"kubernetes">, send: Fetch) {
  const api = rest("Kubernetes", slashless(url), bearer(token), trusting(send, ca));
  return {
    api,
    url: slashless(url),
    ca,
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

import { readFileSync } from "node:fs";
import type { Environment } from "@hirz/providers";

export type Metadata = {
  name: string;
  namespace?: string;
  uid?: string;
  resourceVersion?: string;
  generation?: number;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
};
export type Item<S = any> = {
  apiVersion?: string;
  kind?: string;
  metadata: Metadata;
  spec?: S;
  data?: Record<string, string>;
  type?: string;
  status?: any;
};
export type Change = { type: "ADDED" | "MODIFIED" | "DELETED" | "BOOKMARK" | "ERROR"; object: Item };
export class KubernetesError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export type Kubernetes = ReturnType<typeof kubernetes>;

const folder = "/var/run/secrets/kubernetes.io/serviceaccount";
/** The few calls to the cluster that are needed, with the identity of this pod. */
export function kubernetes(env: Environment) {
  const base = env.KUBERNETES_API ?? `https://${env.KUBERNETES_SERVICE_HOST}:${env.KUBERNETES_SERVICE_PORT ?? 443}`;
  const files = env.KUBERNETES_FILES ?? folder;
  const ca = readFileSync(`${files}/ca.crt`, "utf8");

  async function send(method: string, path: string, body?: unknown, type = "application/json", signal?: AbortSignal) {
    // The cluster changes the token in the file while this program runs.
    const token = readFileSync(`${files}/token`, "utf8").trim();
    const response = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body !== undefined && { "content-type": type }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: signal ?? AbortSignal.timeout(30_000),
      tls: { ca },
    } as RequestInit);
    if (response.ok) return response;
    const answer = (await response.json().catch(() => ({}))) as { message?: string };
    throw new KubernetesError(response.status, answer.message ?? `Kubernetes answered ${response.status}.`);
  }
  const json = async <T = Item>(method: string, path: string, body?: unknown, type?: string) =>
    (await send(method, path, body, type)).json() as Promise<T>;
  return {
    get: <T = Item>(path: string) =>
      json<T>("GET", path).catch((error): undefined => {
        if (error instanceof KubernetesError && error.status === 404) return;
        throw error;
      }),
    list: async (path: string) => (await json<{ items: Item[] }>("GET", path)).items,
    create: <T = Item>(path: string, body: object) => json<T>("POST", path, body),
    replace: (path: string, body: object) => json("PUT", path, body),
    /** Changes only the fields that are named. */
    patch: (path: string, body: object) => json("PATCH", path, body, "application/merge-patch+json"),
    delete: (path: string) => json("DELETE", path),
    /** Calls `seen` for everything that is there, and then for every change, until it is stopped. */
    async watch(
      path: string,
      only: Record<string, string>,
      seen: (change: Change) => void,
      signal: AbortSignal,
      failed: (error: unknown) => void,
    ) {
      const start = `${path}?${new URLSearchParams(only)}`;
      const there = new Map<string, Item>();
      const tell = (change: Change) => {
        const { namespace, name } = change.object.metadata;
        if (change.type === "DELETED") there.delete(`${namespace}/${name}`);
        else there.set(`${namespace}/${name}`, change.object);
        seen(change);
      };
      while (!signal.aborted) {
        try {
          const found = await json<{ metadata: { resourceVersion: string }; items: Item[] }>("GET", start);
          // What went while nobody watched is not in the list, and nothing else would ever say so.
          const now = new Set(found.items.map(({ metadata }) => metadata.uid));
          for (const object of [...there.values()])
            if (!now.has(object.metadata.uid)) tell({ type: "DELETED", object });
          for (const object of found.items) tell({ type: "ADDED", object });
          let version = found.metadata.resourceVersion;
          for (;;) {
            const search = `watch=1&allowWatchBookmarks=true&timeoutSeconds=300&resourceVersion=${version}`;
            const ending = AbortSignal.any([signal, AbortSignal.timeout(330_000)]);
            const { body } = await send("GET", `${start}&${search}`, undefined, undefined, ending);
            let text = "";
            const decoder = new TextDecoder();
            for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
              text += decoder.decode(part, { stream: true });
              const lines = text.split("\n");
              text = lines.pop()!;
              for (const line of lines) {
                const change = JSON.parse(line) as Change;
                // The version is too old. Everything is read anew.
                if (change.type === "ERROR") throw new KubernetesError(410, "The watch is too old.");
                version = change.object.metadata.resourceVersion ?? version;
                if (change.type !== "BOOKMARK") tell(change);
              }
            }
          }
        } catch (error) {
          if (signal.aborted) return;
          if (!(error instanceof KubernetesError && error.status === 410)) failed(error);
          await Bun.sleep(1000 + Math.random() * 2000);
        }
      }
    },
  };
}
export const paths = {
  secret: (namespace: string, name = "") => `/api/v1/namespaces/${namespace}/secrets${name && `/${name}`}`,
  token: (namespace: string, account: string) =>
    `/api/v1/namespaces/${namespace}/serviceaccounts/${encodeURIComponent(account)}/token`,
  workloads: (namespace: string, kind: string, name = "") =>
    `/apis/apps/v1/namespaces/${namespace}/${kind}${name && `/${name}`}`,
  own: (kind: string, namespace?: string, name = "") =>
    `/apis/hirz.dev/v1${namespace ? `/namespaces/${namespace}` : ""}/${kind}${name && `/${name}`}`,
};

import { createHash, createPrivateKey, sign } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest } from "../http";
import { oneByOne, pages, syncing, valuesOf } from "../sync";

export function ociConnection(settings: ConnectionSettings<"oci">, send: Fetch) {
  const { region, tenancy, user, fingerprint, privateKey } = settings;
  const key = createPrivateKey(privateKey);
  /** Oracle has no token. Every request is signed. */
  const signed: Fetch = (input, init = {}) => {
    const url = new URL(input as string);
    const { method = "GET", body } = init;
    const given = init.headers as Record<string, string>;
    const parts: [string, string][] = [
      ["date", new Date().toUTCString()],
      ["(request-target)", `${method.toLowerCase()} ${url.pathname}${url.search}`],
      ["host", url.host],
    ];
    if (method === "POST" || method === "PUT") {
      const text = (body as string | undefined) ?? "";
      parts.push(
        ["content-length", String(Buffer.byteLength(text))],
        ["content-type", "application/json"],
        ["x-content-sha256", createHash("sha256").update(text).digest("base64")],
      );
    }
    const text = parts.map(([name, value]) => `${name}: ${value}`).join("\n");
    const signature = sign("sha256", Buffer.from(text), key).toString("base64");
    const headers: Record<string, string> = {
      ...given,
      ...Object.fromEntries(parts.filter(([name]) => !/^(\(|host|content-length)/.test(name))),
      authorization:
        `Signature version="1",keyId="${tenancy}/${user}/${fingerprint}",algorithm="rsa-sha256",` +
        `headers="${parts.map(([name]) => name).join(" ")}",signature="${signature}"`,
    };
    // Oracle wants to see the length of an empty body too.
    const empty = body === undefined && (method === "POST" || method === "PUT");
    return send(url, { ...init, headers, ...(empty && { body: "" }) });
  };
  const service = (name: string, version: string) =>
    rest("Oracle Cloud", `https://${name}.${region}.oci.oraclecloud.com/${version}`, {}, signed);
  return {
    service,
    check: async () => (await service("identity", "20160918")("GET", `/users/${part(user)}`)).name as string,
  };
}
type Oci = ReturnType<typeof ociConnection>;
type Secret = { id: string; secretName: string; lifecycleState: string };

export const ociSync = syncing<Oci, "oci-vault">("oci-vault", {
  place({ service }, { compartment, vault, key }) {
    const api = service("vaults", "20180608");
    const values = service("secrets.vaults", "20190301");
    /** Secrets on their way out keep their names, and can be brought back. */
    let leaving = new Map<string, string>();
    const content = (value: string) => ({
      secretContent: {
        contentType: "BASE64",
        content: Buffer.from(value).toString("base64"),
        stage: "CURRENT",
      },
    });
    return {
      async read(wanted) {
        const query = `compartmentId=${part(compartment)}&vaultId=${part(vault)}&limit=100`;
        const all = await pages<Secret, string>(async (page) => {
          let next: string | null = null;
          const items = await api<Secret[]>("GET", `/secrets?${query}${page ? `&page=${part(page)}` : ""}`, undefined, {
            read: async (response) => {
              next = response.headers.get("opc-next-page");
              return (await response.json()) as Secret[];
            },
          });
          return { items, next };
        });
        const isLeaving = ({ lifecycleState }: Secret) => /DELETION|DELETING/.test(lifecycleState);
        leaving = new Map(all.filter(isLeaving).map(({ id, secretName }) => [secretName, id]));
        const there = all
          .filter((one) => !isLeaving(one) && one.lifecycleState !== "DELETED")
          .map(({ id, secretName }) => ({ key: secretName, ref: id }));
        return valuesOf(there, wanted, async ({ ref }) => {
          const { secretBundleContent } = await values("GET", `/secretbundles/${part(ref!)}`);
          return Buffer.from(secretBundleContent.content, "base64").toString();
        });
      },
      apply: oneByOne({
        async write(name, value, was) {
          const back = was ? undefined : leaving.get(name);
          if (back) await api("POST", `/secrets/${part(back)}/actions/cancelDeletion`);
          const id = was?.ref ?? back;
          if (id) return api("PUT", `/secrets/${part(id)}`, content(value));
          return api("POST", "/secrets", {
            compartmentId: compartment,
            vaultId: vault,
            keyId: key,
            secretName: name,
            ...content(value),
          });
        },
        // One day is the least that Oracle allows, and it is counted when the request arrives.
        remove: ({ ref }) =>
          api("POST", `/secrets/${part(ref!)}/actions/scheduleDeletion`, {
            timeOfDeletion: new Date(Date.now() + 25 * 3600_000).toISOString(),
          }),
      }),
    };
  },
});

import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest, slashless } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function terraformConnection({ token, url }: ConnectionSettings<"terraform-cloud">, send: Fetch) {
  const headers = { ...bearer(token), "content-type": "application/vnd.api+json" };
  const api = rest("HCP Terraform", `${slashless(url)}/api/v2`, headers, send);
  return { api, check: async () => (await api("GET", "/account/details")).data.attributes.username as string };
}
type Terraform = ReturnType<typeof terraformConnection>;
type Variable = { id: string; attributes: { key: string; category: string; "version-id"?: string } };

export const terraformSync = syncing<Terraform, "terraform-cloud">("terraform-cloud", {
  place({ api }, { workspace, variableSet, category }) {
    const base = workspace
      ? `/workspaces/${part(workspace)}/vars`
      : `/varsets/${part(variableSet!)}/relationships/vars`;
    return {
      read: async () =>
        (
          await pages<Variable, number>(async (page = 1) => {
            const { data, meta } = await api("GET", `${base}?page[size]=100&page[number]=${page}`);
            return { items: data, next: meta?.pagination?.["next-page"] };
          })
        )
          .filter(({ attributes }) => attributes.category === category)
          .map(({ id, attributes }) => ({ key: attributes.key, ref: id, mark: attributes["version-id"] })),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PATCH", `${base}/${was.ref}`, {
                data: { type: "vars", id: was.ref, attributes: { value, sensitive: true } },
              })
            : api("POST", base, {
                data: { type: "vars", attributes: { key, value, category, hcl: false, sensitive: true } },
              }),
        remove: ({ ref }) => api("DELETE", `${base}/${ref}`),
      }),
    };
  },
});

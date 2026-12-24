/** The pages of the documentation in the order they are read. The words for the groups are in the messages. */
export const pages = {
  start: ["", "concepts", "secrets", "command-line"],
  use: ["libraries", "mobile", "ci", "kubernetes", "terraform", "agent", "syncs", "scanning"],
  agents: [
    "agents",
    "agents/containers",
    "agents/dev-containers",
    "agents/kubernetes",
    "agents/other-machines",
    "agents/proxy",
  ],
  keys: ["rotations", "dynamic-secrets", "keys", "signing", "kmip", "cluster-keys", "decoys", "accounts", "gateways"],
  certificates: ["certificates", "certificate-services", "certificate-places", "certificate-programs"],
  people: ["access", "single-sign-on", "audit"],
  run: ["self-hosting", "deploy/server", "deploy/clouds", "deploy/kubernetes", "releases", "migrate"],
  more: ["commands", "api", "security-review", "decisions"],
} as const;

export type Group = keyof typeof pages;
export const groupOf = (slug: string) =>
  (Object.keys(pages) as Group[]).find((group) => (pages[group] as readonly string[]).includes(slug)) ?? "more";

/** Made from the code, or for those who check it: these stay in English, and every other page is in Arabic too. */
export const englishOnly = (slug: string) => /^(commands|security-review|decisions)(\/|$)/.test(slug);

export const inOrder = Object.values(pages).flat() as string[];
export const hrefOf = (slug: string) => (slug ? `/docs/${slug}` : "/docs");
export const repository = "https://github.com/salemaljebaly/hirz";

/** The name of a heading in an address, the same one that GitHub makes. */
export const anchorOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replaceAll(" ", "-");

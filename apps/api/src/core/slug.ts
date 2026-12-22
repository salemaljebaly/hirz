/** A readable address from a name in any language, and a short random one when no letter is left. */
export async function slugFor(name: string, taken: (slug: string) => Promise<boolean>): Promise<string> {
  const base = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const random = () => crypto.randomUUID().slice(0, 6);
  let slug = base || random();
  while (await taken(slug)) slug = `${base || "x"}-${random()}`;
  return slug;
}

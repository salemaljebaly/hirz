import {
  type At,
  type Found,
  type FoundSecret,
  folderKey,
  type Item,
  type Spot,
  show,
  spotKey,
  type Tree,
} from "./tree";

const reference = /\$\{([^${}\s]+)\}/g;
/** Writes a value so that it is read back exactly as it stands. */
export const literal = (value: string) => value.replace(reference, "$$$&");

/** Gives every name one that we take, and never the same one twice. Names that fit already keep theirs. */
function fitting(names: Iterable<string>, clean: (name: string) => string): Map<string, string> {
  const all = [...new Set(names)].sort();
  const result = new Map(all.filter((name) => clean(name) === name).map((name) => [name, name]));
  const taken = new Set(result.keys());
  for (const name of all) {
    if (result.has(name)) continue;
    const wish = clean(name);
    let next = wish;
    for (let i = 2; taken.has(next); i++) next = `${wish}${clean("_") === "_" ? "_" : "-"}${i}`;
    taken.add(next);
    result.set(name, next);
  }
  return result;
}
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "x";
const segment = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_") || "_";
const secretName = (name: string) => name.replace(/[\s/=:]/g, "_").slice(0, 500) || "_";

/** The most characters in one value. */
const longest = 900_000;

const partsOf = (path: string) => path.split("/").filter(Boolean);
const above = (path: string) => {
  const parts = partsOf(path);
  return parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`);
};
function fittingPaths(paths: Iterable<string>) {
  const inside = new Map<string, Set<string>>();
  for (const path of paths)
    for (const each of above(path)) {
      const parent = each.slice(0, each.lastIndexOf("/")) || "/";
      inside.set(parent, (inside.get(parent) ?? new Set()).add(each.slice(each.lastIndexOf("/") + 1)));
    }
  const result = new Map([["/", "/"]]);
  const go = (from: string, to: string) => {
    for (const [name, next] of fitting(inside.get(from) ?? [], segment)) {
      const [before, after] = [from, to].map((base) => (base === "/" ? "" : base));
      result.set(`${before}/${name}`, `${after}/${next}`);
      go(`${before}/${name}`, `${after}/${next}`);
    }
  };
  go("/", "/");
  return result;
}

/** Reads values the way our own server does: folders, imports, then references. */
export function reader(tree: Pick<Tree, "imports" | "environments"> & { secrets: Item[] }) {
  const own = new Map<string, Map<string, Item>>();
  for (const secret of tree.secrets) {
    const key = folderKey(secret);
    own.set(key, (own.get(key) ?? new Map()).set(secret.name, secret));
  }
  const imports = new Map(tree.imports.map((one) => [folderKey(one), one.from]));
  const slugs = new Set(tree.environments.map(({ slug }) => slug));
  const whole = new Map<string, Map<string, Item>>();
  const folder = (at: At, trail: string[] = []): Map<string, Item> => {
    const here = folderKey(at);
    const known = !trail.length && whole.get(here);
    if (known) return known;
    const result = new Map<string, Item>();
    for (const from of imports.get(here) ?? [])
      if (!trail.includes(folderKey(from)))
        for (const [name, item] of folder(from, [...trail, here])) result.set(name, item);
    for (const [name, item] of own.get(here) ?? []) result.set(name, item);
    if (!trail.length) whole.set(here, result);
    return result;
  };
  const target = (text: string, from: At): Item | undefined => {
    const near = folder(from).get(text);
    if (near) return near;
    const [environment, ...parts] = text.split(".");
    if (!parts.length || !slugs.has(environment!)) return undefined;
    for (let split = parts.length - 1; split >= 0; split--) {
      const found = folder({ environment: environment!, path: `/${parts.slice(0, split).join("/")}` });
      const item = found.get(parts.slice(split).join("."));
      if (item) return item;
    }
    return undefined;
  };
  /** Nothing when a reference leads nowhere or in a circle. */
  const value = (secret: Item, trail: string[] = []): string | undefined => {
    const here = spotKey(secret);
    if (trail.includes(here)) return undefined;
    let lost = false;
    const text = secret.value.replace(/(\$?)\$\{([^${}\s]+)\}/g, (whole, sign: string, name: string) => {
      if (sign) return whole.slice(1);
      const item = target(name, secret);
      const inner = item && value(item, [...trail, here]);
      if (inner === undefined) lost = true;
      return inner ?? "";
    });
    return lost ? undefined : text;
  };
  return { value, target };
}

/** Readers ask for many things at once, and answers come as they like. The same source has to give the same report. */
const inOrder = <T>(list: T[], key: (one: T) => string) =>
  list
    .map((one) => ({ key: key(one), one }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ one }) => one);

/** Turns what a reader found into what we can store, and writes down everything that changes on the way. */
export function prepare(all: Found, chosen?: Record<string, string>): Tree {
  const { project, reference: means } = all;
  const leftovers = [...all.leftovers];
  const renamed: Tree["renamed"] = [];

  const slugs = fitting(
    all.environments.map(({ slug }) => slug),
    slugOf,
  );
  if (chosen)
    for (const [from, to] of [...slugs])
      if (Object.hasOwn(chosen, to)) slugs.set(from, chosen[to]!);
      else slugs.delete(from);
  const inside = <T extends At>(list: T[]) => list.filter((one) => slugs.has(one.environment));
  const fits = (one: Found["secrets"][number]) => {
    if (one.value.length <= longest) return true;
    leftovers.push({ kind: "too-large", name: show(one) });
    return false;
  };
  const found = {
    environments: all.environments.filter(({ slug }) => slugs.has(slug)),
    folders: inside(all.folders),
    secrets: inside(all.secrets).filter(fits),
    imports: inside(all.imports),
  };
  const environment = (slug: string) => slugs.get(slug)!;
  for (const [from, to] of slugs) if (from !== to) renamed.push({ kind: "environment", from, to, where: "" });
  const paths = fittingPaths(
    [...found.folders, ...found.secrets, ...found.imports, ...found.imports.flatMap(({ from }) => from)].map(
      ({ path }) => path,
    ),
  );
  const at = <T extends At>(place: T): At => ({
    environment: environment(place.environment),
    path: paths.get(place.path) ?? place.path,
  });
  for (const [from, to] of paths)
    if (from.split("/").at(-1) !== to.split("/").at(-1)) renamed.push({ kind: "folder", from, to, where: "" });

  const inFolder = new Map<string, FoundSecret[]>();
  for (const secret of found.secrets) {
    const key = folderKey(secret);
    inFolder.set(key, [...(inFolder.get(key) ?? []), secret]);
  }
  const spots = new Map<string, Spot>();
  for (const list of inFolder.values()) {
    const names = fitting(
      list.map(({ name }) => name),
      secretName,
    );
    for (const secret of list) {
      const spot = { ...at(secret), name: names.get(secret.name)! };
      spots.set(spotKey(secret), spot);
      if (spot.name !== secret.name)
        renamed.push({ kind: "secret", from: secret.name, to: spot.name, where: folderKey(spot) });
    }
  }

  const tidy = (text: string, most: number, secret: Spot) => {
    if (text.length > most) leftovers.push({ kind: "long-text", name: show(secret) });
    return text.slice(0, most);
  };
  const withReferences = new Set<string>();
  const secrets: (Item & { reads: string | undefined })[] = found.secrets.map((one) => {
    const spot = spots.get(spotKey(one))!;
    const lost: string[] = [];
    let value = literal(one.value);
    if (means && !one.literal && value !== one.value)
      value = one.value.replace(reference, (whole, text: string) => {
        const target = means(text, one);
        const to = target && spots.get(spotKey(target));
        if (!to) {
          lost.push(text);
          return `$${whole}`;
        }
        withReferences.add(spotKey(spot));
        const near = to.environment === spot.environment && to.path === spot.path;
        return near ? `\${${to.name}}` : `\${${[to.environment, ...partsOf(to.path), to.name].join(".")}}`;
      });
    // When the other tool says what an application reads, the comparison below finds this out.
    if (lost.length && one.reads === undefined) leftovers.push({ kind: "reference", name: show(spot) });
    const metadata = Object.fromEntries(
      Object.entries(one.metadata ?? {})
        .slice(0, 50)
        .map(([key, text]) => [key.slice(0, 100), tidy(text, 1000, spot)]),
    );
    return {
      ...spot,
      value,
      reads: one.reads,
      ...(one.comment && { comment: tidy(one.comment, 5000, spot) }),
      ...(one.tags?.length && { tags: [...new Set(one.tags.map((tag) => tag.slice(0, 60)))].slice(0, 20).sort() }),
      ...(Object.keys(metadata).length && { metadata }),
      ...(one.reminder && { reminder: one.reminder }),
    };
  });
  const environments = found.environments.map(({ slug, name }) => ({
    slug: environment(slug),
    name: name.trim().slice(0, 100) || environment(slug),
  }));
  const imports = found.imports.map((one) => {
    for (const from of one.from)
      if (!slugs.has(from.environment))
        leftovers.push({ kind: "import", name: folderKey(from), where: folderKey(at(one)) });
    return { ...at(one), from: inside(one.from).map(at) };
  });

  // A reference that would read differently here is replaced by what the application reads there today.
  for (let changed = true; changed; ) {
    changed = false;
    const { value } = reader({ environments, secrets, imports });
    for (const secret of secrets) {
      if (secret.reads === undefined || value(secret) === secret.reads) continue;
      secret.value = literal(secret.reads);
      withReferences.delete(spotKey(secret));
      leftovers.push({ kind: "reference", name: show(secret) });
      changed = true;
    }
  }

  const folders = new Map(
    [...found.folders, ...found.secrets, ...found.imports].map((one) => {
      const place = at(one);
      return [folderKey(place), place];
    }),
  );
  return {
    project: { name: project.name.trim().slice(0, 100), description: project.description.slice(0, 500) },
    environments,
    folders: inOrder([...folders.values()], folderKey).filter(({ path }) => path !== "/"),
    secrets: inOrder(secrets, spotKey).map(({ reads: _, ...item }) => item),
    imports: inOrder(imports, folderKey).filter(({ from }) => from.length),
    renamed: inOrder(renamed, ({ kind, where, from }) => `${kind} ${where} ${from}`),
    references: withReferences.size,
    leftovers: inOrder(leftovers, ({ kind, where, name }) => `${kind} ${where} ${name}`),
  };
}

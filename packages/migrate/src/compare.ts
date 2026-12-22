import { sha256 } from "@hirz/crypto";
import { type At, folderKey, type Import, type Item, spotKey, type Tree } from "./tree";

export type Here = {
  environments: Set<string>;
  folders: Set<string>;
  /** `fixed` belongs to a sync or a rotation, so nobody else changes it. */
  secrets: Map<string, Item & { fixed: boolean }>;
  imports: Map<string, At[]>;
};
export const nothing = (): Here => ({
  environments: new Set(),
  folders: new Set(),
  secrets: new Map(),
  imports: new Map(),
});
export type Step = { kind: "create" | "update" | "keep" | "same"; item: Item };
export type Steps = { environments: Tree["environments"]; folders: At[]; secrets: Step[]; imports: Import[] };

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (all: Record<string, string> = {}) => Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1));
/** What the other tool has nothing to say about does not count as a difference. */
const isSame = (next: Item, now: Item) =>
  next.value === now.value &&
  (!next.comment || next.comment === now.comment) &&
  (!next.tags || equal(next.tags, [...(now.tags ?? [])].sort())) &&
  (!next.metadata || equal(sorted(next.metadata), sorted(now.metadata))) &&
  (!next.reminder ||
    equal([next.reminder.everyDays, next.reminder.note], [now.reminder?.everyDays, now.reminder?.note]));

/** What has to be done so that everything there is also here. Nothing here is ever deleted. */
export function compare(tree: Tree, here: Here, replace: boolean): Steps {
  return {
    environments: tree.environments.filter(({ slug }) => !here.environments.has(slug)),
    folders: tree.folders.filter((at) => !here.folders.has(folderKey(at))),
    secrets: tree.secrets.map((item) => {
      const now = here.secrets.get(spotKey(item));
      if (!now) return { kind: "create", item };
      if (isSame(item, now)) return { kind: "same", item };
      return { kind: replace && !now.fixed ? "update" : "keep", item };
    }),
    imports: tree.imports.filter((one) => {
      const now = here.imports.get(folderKey(one)) ?? [];
      return !equal(now, one.from) && (replace || !now.length);
    }),
  };
}

export type Sum = { count: number; checksum: string };
/** One number for many secrets. `print` hides the values, so the number may be shown. */
export const sumOf = (items: Item[], print: (value: string) => string): Sum => ({
  count: items.length,
  checksum: sha256(
    items
      .map(({ path, name, value }) => `${path}\n${name}\n${print(value)}`)
      .sort()
      .join("\n\n"),
  ).slice(0, 32),
});

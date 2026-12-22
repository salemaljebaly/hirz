import type { AnswerInput, contract, SyncFacts } from "@hirz/contracts";
import type { SyncOptions } from "@hirz/db";
import type { There } from "@hirz/providers";

export type Planned = AnswerInput<typeof contract.syncs.plan>["changes"][number];
export type Wanted = Map<string, { name: string; value: string; print: Buffer }>;
export type Known = Map<string, { print: Buffer; mark: string | null }>;

/**
 * Compares what should be there with what is there. A name that this sync
 * never wrote belongs to somebody else and is only touched when it is wanted
 * here too, or when the sync was told to own the place.
 */
export function comparePlaces(input: {
  wanted: Wanted;
  there: There[];
  known: Known;
  options: SyncOptions;
  facts: Pick<SyncFacts, "shows">;
  printOf: (value: string) => Buffer;
  everything?: boolean;
}): Planned[] {
  const { wanted, known, options, facts, printOf } = input;
  const there = new Map(input.there.map((one) => [one.key, one]));
  const plan: Planned[] = [];
  for (const [key, { value, print }] of wanted) {
    const [now, ours] = [there.get(key), known.get(key)];
    const add = (change: Planned["change"], reason: Planned["reason"]) => plan.push({ key, change, reason });
    if (!now) {
      add("create", ours ? "missing-there" : "new");
      continue;
    }
    const changedHere = !!ours && !ours.print.equals(print);
    const changedThere =
      now.value !== undefined
        ? !!ours && !ours.print.equals(printOf(now.value))
        : !!ours?.mark && !!now.mark && now.mark !== ours.mark;
    if (now.value === value) add(input.everything ? "update" : "same", "as-asked");
    else if (changedHere) add("update", "changed-here");
    else if (changedThere) add("update", "changed-there");
    else if (!ours) add("update", now.value === undefined ? "cannot-tell" : "different-there");
    else if (now.value !== undefined) add("update", "different-there");
    else add(input.everything ? "update" : "same", facts.shows === "names" ? "cannot-tell" : "as-asked");
  }
  for (const { key, fixed } of input.there) {
    if (wanted.has(key)) continue;
    const inReach = key.startsWith(options.prefix) && key.endsWith(options.suffix) && !fixed;
    if (known.has(key) && options.deletes !== "never") plan.push({ key, change: "delete", reason: "gone-here" });
    else if (!known.has(key) && options.deletes === "all" && inReach)
      plan.push({ key, change: "delete", reason: "not-ours" });
    else plan.push({ key, change: "foreign", reason: known.has(key) ? "gone-here" : "not-ours" });
  }
  const order = { delete: 0, update: 1, create: 2, same: 3, foreign: 4 };
  return plan.sort((a, b) => order[a.change] - order[b.change] || (a.key < b.key ? -1 : 1));
}

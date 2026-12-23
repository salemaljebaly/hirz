import type { ConnectionKind, ConnectionSettings, SyncKind, SyncTarget } from "@hirz/contracts";
import type { Reach } from "./databases/sql";
import { type Fetch, ProviderError } from "./http";
import type { Repositories } from "./repositories";

/** One name as the other service has it. */
export type There = {
  key: string;
  /** Missing when the service does not show values. */
  value?: string | undefined;
  /** Changes whenever the value does: a revision, or the time of the last change. */
  mark?: string | undefined;
  /** What the service itself calls it, for changing and deleting. */
  ref?: string | undefined;
  /** Belongs to the service or to another tool, so it is never touched. */
  fixed?: boolean | undefined;
};
export type Change =
  { kind: "write"; key: string; value: string; was: There | undefined } | { kind: "delete"; key: string; was: There };

/** The place on the other side that a sync keeps in step. */
export type SyncPlace = {
  /** `wanted` are the names that count here. Values of others may be left out. */
  read(wanted: ReadonlySet<string>): Promise<There[]>;
  /** Carries the changes out. `done` is called for each one that the service confirmed. */
  apply(changes: Change[], done: (key: string) => void): Promise<void>;
};

/** For services that take one name at a time. New names come before deletions, so a rename leaves no gap. */
export function oneByOne(
  how: {
    write(key: string, value: string, was: There | undefined): Promise<unknown>;
    remove(was: There): Promise<unknown>;
    /** After the last change, for services that have to be told to take them over. */
    finish?(): Promise<unknown>;
  },
  atOnce = 4,
): SyncPlace["apply"] {
  return async (changes, done) => {
    const waiting = [...changes].sort((a, b) => Number(a.kind === "delete") - Number(b.kind === "delete"));
    let failure: unknown;
    const run = async () => {
      for (let change = waiting.shift(); change && !failure; change = waiting.shift()) {
        try {
          if (change.kind === "write") await how.write(change.key, change.value, change.was);
          else await how.remove(change.was);
          done(change.key);
        } catch (error) {
          // Somebody else deleted it first.
          if (change.kind === "delete" && error instanceof ProviderError && error.status === 404) done(change.key);
          else failure ??= Object.assign(error as Error, { key: change.key });
        }
      }
    };
    await Promise.all(Array.from({ length: atOnce }, run));
    if (failure) throw failure;
    await how.finish?.();
  };
}
/** For services that take everything in one request. `make` gets all names as they should be afterwards. */
export function allAtOnce(
  read: () => Promise<There[]>,
  write: (next: Map<string, string>, changes: Change[]) => Promise<unknown>,
): SyncPlace {
  let before: There[] = [];
  return {
    read: async () => (before = await read()),
    async apply(changes, done) {
      const next = new Map(before.map(({ key, value }) => [key, value ?? ""]));
      for (const change of changes)
        if (change.kind === "write") next.set(change.key, change.value);
        else next.delete(change.key);
      await write(next, changes);
      for (const { key } of changes) done(key);
    },
  };
}
/** Does the work for each one, some at the same time. The first failure ends it. */
export async function manyAtOnce<T>(list: readonly T[], atOnce: number, work: (one: T) => Promise<unknown>) {
  const waiting = [...list];
  const run = async () => {
    while (waiting.length) await work(waiting.shift()!);
  };
  try {
    await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, run));
  } finally {
    waiting.length = 0;
  }
}
/** Adds the values of the names that count here, for services that show one value at a time. */
export async function valuesOf(
  there: There[],
  wanted: ReadonlySet<string>,
  get: (one: There) => Promise<string | undefined>,
  atOnce = 8,
): Promise<There[]> {
  const gone = new Set<string>();
  const ours = there.filter(({ key }) => wanted.has(key));
  await manyAtOnce(ours, atOnce, async (one) => {
    const value = await get(one);
    if (value === undefined) gone.add(one.key);
    else one.value = value;
  });
  return there.filter(({ key }) => !gone.has(key));
}
/** Asks for page after page until there is no next one. */
export async function pages<T, N>(get: (next: N | undefined) => Promise<{ items: T[]; next?: N | null | undefined }>) {
  const found: T[] = [];
  let next: N | undefined;
  for (let i = 0; i < 1000; i++) {
    const page = await get(next);
    found.push(...page.items);
    if (page.next === undefined || page.next === null || page.next === "") return found;
    next = page.next;
  }
  return found;
}

export type Choice = { value: string; label: string };
/** A signed-in client of one service. `check` answers with the name the service knows us by. */
/** Certificates that lie somewhere at another service, each place with what is in it. Never a private key. */
export type Lying = { place: string; pems: string[] };
export type Lyings = { found: Lying[]; problem?: string };
export type Service = {
  check(): Promise<string>;
  /** Every certificate that is there, for those kinds that may have some. */
  certificates?(where: { namespaces?: string[]; everySecret?: boolean; folders?: string[] }): Promise<Lyings>;
  /** The repositories that it can see. */
  repositories?: Repositories;
  /** Settings that nobody typed and that the check found out, such as the host key of a server. */
  learned?(): Record<string, unknown>;
};
export type Connect<K extends ConnectionKind> = (settings: ConnectionSettings<K>, send: Fetch, reach: Reach) => Service;
export type Syncing<S extends Service, K extends SyncKind> = {
  place(service: S, target: SyncTarget<K>): SyncPlace;
  /** What there is to choose from, for a field of the target. */
  choices?: { [F in keyof SyncTarget<K>]?: (service: S, target: Partial<SyncTarget<K>>) => Promise<Choice[]> };
};
/** The service first, then the kind of sync. */
export const syncing = <S extends Service, K extends SyncKind>(_kind: K, how: Syncing<S, K>): Syncing<S, K> => how;
export const named = (names: (string | undefined | null)[]): Choice[] =>
  names.filter((name) => !!name).map((name) => ({ value: name!, label: name! }));
/** Every certificate in a text, and nothing else that is in it. */
export const pemsOf = (text: string) =>
  text.match(/-----BEGIN (?:TRUSTED |X509 )?CERTIFICATE-----[^-]+-----END (?:TRUSTED |X509 )?CERTIFICATE-----/g) ?? [];

import { randomInt } from "node:crypto";
import type { DynamicKind, DynamicSettings, RotationKind, RotationSettings } from "@hirz/contracts";
import type { Choice, Service } from "./sync";

/** What is asked for. The name and the password are ours, so they are known before anybody is asked. */
export type Grant = { name: string; password: string; until: Date };
/** What the other side needs to find a credential again. It is stored sealed. */
export type Handle = Record<string, unknown>;
export type Issued = {
  fields: Record<string, string>;
  handle?: Handle;
  /** When the service chose another end than the one that was asked for. */
  until?: Date;
};
export type Held = { name: string; handle?: Handle | undefined };
/** Makes credentials for a short time. */
export type Issuer = {
  issue(grant: Grant): Promise<Issued>;
  /** Missing when the other side does not know about the end, so there is nothing to move there. */
  renew?(held: Held, until: Date): Promise<unknown>;
  /**
   * Takes it away. That it is not there, or never was, is a good end too.
   * Without a handle it is found by its name. Where the service knows no names
   * the answer is `false`, and it lasts until its own end.
   */
  remove(held: Held): Promise<unknown>;
};
export type Naming = {
  /** The longest name that the service takes. */
  length?: number;
  upper?: boolean;
  /** A line in the place of the underscore, for services that only take names of hosts. */
  dash?: boolean;
  /** The longest password. */
  password?: number;
};
export type Dynamic<S extends Service | undefined, K extends DynamicKind> = {
  issuer(service: S, settings: DynamicSettings<K>): Issuer;
  naming?: Naming;
  /** What is made once, when the dynamic secret is: settings that nobody typed, and what everybody may know of them. */
  prepare?(settings: DynamicSettings<K>): { settings: DynamicSettings<K>; publicKey: string };
  choices?: Choices<S, DynamicSettings<K>>;
};
export type Choices<S, T> = { [F in keyof T]?: (service: S, settings: Partial<T>) => Promise<Choice[]> };
/** The service first, then the kind. */
export const issuing = <S extends Service | undefined, K extends DynamicKind>(
  _kind: K,
  how: Dynamic<S, K>,
): Dynamic<S, K> => how;

/** Accounts that exist and take turns. */
export type Turns = {
  how: "turns";
  set(account: string, password: string): Promise<unknown>;
  /** Signs in with it, the way whoever uses it will. */
  check(account: string, password: string): Promise<unknown>;
  /** For services where one account can have two passwords at once. */
  add?(account: string, password: string): Promise<unknown>;
  drop?(account: string, password: string): Promise<unknown>;
  fields(account: string, password: string): Record<string, string>;
};
/** Keys that are made beside each other. */
export type Keys = {
  how: "keys";
  /**
   * For services whose keys have no names: all that are there. It is written
   * down before a key is made, so one whose answer was lost is the one more.
   */
  all?(): Promise<string[]>;
  /** Keys with this name, or those that were not there before. */
  find(name: string, before: string[]): Promise<Handle[]>;
  make(name: string): Promise<{ fields: Record<string, string>; handle: Handle }>;
  /** Makes it the one that counts, where that is a step of its own. Doing it twice does no harm. */
  start?(handle: Handle): Promise<unknown>;
  check?(fields: Record<string, string>): Promise<unknown>;
  /** That it is not there any more is a good end. */
  remove(handle: Handle): Promise<unknown>;
};
export type Rotor = Turns | Keys;
export type Rotating<S extends Service, K extends RotationKind> = {
  rotor(service: S, settings: RotationSettings<K>): Rotor;
  password?: { length?: number; plain?: boolean };
  choices?: Choices<S, RotationSettings<K>>;
};
export const rotating = <S extends Service, K extends RotationKind>(_kind: K, how: Rotating<S, K>): Rotating<S, K> =>
  how;

const [small, capital, digit] = ["abcdefghijkmnpqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789"];
const one = (from: string) => from[randomInt(from.length)]!;
const some = (from: string, count: number) => Array.from({ length: count }, () => one(from)).join("");
/**
 * Letters, digits and `_`: nothing that a statement, an address or a shell
 * reads as something else. It has one of each, because many services insist.
 */
export function newPassword(length = 32) {
  const all = small + capital + digit;
  return `${one(small)}${one(capital)}${one(digit)}_${some(all, length - 4)}`;
}
/** Begins with a word, so people see at the other side where it comes from. */
export function newName(naming: Naming = {}, word = "hirz") {
  const length = Math.min(naming.length ?? 28, 28);
  const name = `${word}${naming.dash ? "-" : "_"}${some(small + digit, length - word.length - 1)}`;
  return naming.upper ? name.toUpperCase() : name;
}

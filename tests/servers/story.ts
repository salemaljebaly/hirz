import { expect, test } from "bun:test";
import type { ConnectionKind, DynamicKind, RotationKind } from "@hirz/contracts";
import { dynamicKinds } from "@hirz/contracts";
import { type Grant, type Keys, newName, newPassword, type ProviderError } from "@hirz/providers";
import { issuer, rotor, service } from "@hirz/providers/services";
import { container } from "./containers";

/**
 * Databases themselves say whether a credential works, may do what was asked
 * and nothing else, and is gone afterwards. Needs Docker. `ONLY=redis,kafka`
 * runs some of them.
 */
const only = Bun.env.ONLY?.split(",");
export const reach = async (host: string, port: number) => ({ host, port });
export const password = "correct-horse-1";
export const host = "127.0.0.1";
export type Fields = Record<string, string>;
export type Story = {
  connection: ConnectionKind;
  start(): Promise<Record<string, unknown>>;
  /** Tables and accounts that the story needs. */
  prepare?(settings: any): Promise<unknown>;
  /** Settings that are let in nowhere. A wrong password unless something else is said. */
  wrong?: Record<string, unknown>;
  target?: Record<string, unknown>;
  may(fields: Fields, settings: any): Promise<unknown>;
  mayNot?(fields: Fields, settings: any): Promise<unknown>;
  /** The service answers with the same after the end for as long as its token lasts. */
  stop?(): Promise<unknown>;
  /** The database itself ends the user when the time is over. */
  ends?: boolean;
  rotation?: { kind: RotationKind; settings: Record<string, unknown> };
};
export const connect = (kind: ConnectionKind, settings: any): any => service(kind, settings, fetch, reach);
export const as = (kind: ConnectionKind, settings: any, fields: Fields = {}) =>
  connect(kind, { ...settings, ...(fields.username && { user: fields.username, password: fields.password }) });
/** Statements as somebody, each on its own. */
export const sql =
  (kind: ConnectionKind, database?: string) =>
  async (settings: any, fields: Fields, ...statements: string[]) => {
    for (const statement of statements)
      await as(kind, settings, fields).as(database ? { database } : {}, (run: any) => run.run(statement));
  };
/** What was there from the run before. */
export const quietly = (work: Promise<unknown>) => work.catch(() => undefined);
export const port = (from: number, to: number) => ["-p", `${host}:${from}:${to}`];
export const env = (values: Fields) => Object.entries(values).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
/** Runs a container until our own check says yes. */
export const running = async (
  kind: ConnectionKind,
  name: string,
  options: string[],
  image: string,
  command: string[],
  settings: Record<string, unknown>,
) => {
  await container(name, options, image, command, () => connect(kind, settings).check());
  return settings;
};
export const rest = async (url: string, fields: Fields, method = "GET", body?: unknown) => {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Basic ${btoa(`${fields.username}:${fields.password}`)}`,
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 200)}`);
  return text;
};

export const refused = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return error as ProviderError;
  }
  throw new Error("It was let in.");
};

/** Every service says itself whether a credential works, may do what was asked and nothing else, and is gone afterwards. */
export const tell = (name: string, story: Story) =>
  real(name, async () => {
    try {
      await run(name, story);
    } finally {
      await story.stop?.();
    }
  });
export function real(name: string, work: () => Promise<void>) {
  if (!only || only.includes(name)) test(`${name}, the real thing`, work, 280_000);
}
async function run(name: string, story: Story) {
  const settings = await story.start();
  await story.prepare?.(settings);
  const from = connect(story.connection, settings);
  expect(await from.check()).toBeString();
  const wrong = await refused(() =>
    connect(story.connection, { ...settings, ...(story.wrong ?? { password: "Wrong_1234" }) }).check(),
  );
  expect([401, wrong.message]).toEqual([wrong.status, wrong.message]);
  const nothing = `${host}:1`;
  const urls = ["url", "tokenUrl", "endpoint"].flatMap((key) =>
    settings[key] ? [[key, String(settings[key]).replace(/\/\/[^/]+/, `//${nothing}`)]] : [],
  );
  const nowhere = { ...settings, port: 1, hosts: [nothing], brokers: [nothing], ...Object.fromEntries(urls) };
  expect((await refused(() => connect(story.connection, nowhere).check())).code).toBe("unreachable");
  if (story.target) await lends(name as DynamicKind, from, settings, story);
  if (story.rotation) await rotates(from, settings, story);
}
async function lends(kind: DynamicKind, from: any, settings: any, story: Story) {
  const target = dynamicKinds[kind].settings.parse(story.target);
  const { naming, ...makes } = issuer(kind, from, target as never);
  const grant = (seconds: number): Grant => ({
    name: newName(naming),
    password: newPassword(naming?.password),
    until: new Date(Date.now() + seconds * 1000),
  });
  const [one, other] = [grant(600), grant(600)];
  const { fields, handle } = await makes.issue(one);
  for (const part of Object.keys(fields)) expect(dynamicKinds[kind].fields as readonly string[]).toContain(part);
  await makes.issue(other);
  await story.may(fields, settings);
  if (story.mayNot) expect((await refused(() => story.mayNot!(fields, settings))).message).not.toContain(one.password);
  await makes.renew?.({ name: one.name, handle }, new Date(Date.now() + 1_200_000));
  await story.may(fields, settings);
  await makes.remove({ name: one.name, handle });
  // Some look at the password again only after two seconds.
  for (let i = 0; ; i++) {
    const works = await story.may(fields, settings).then(
      () => true,
      () => false,
    );
    if (!works) break;
    if (i === 20) throw new Error("It works after its end.");
    await Bun.sleep(500);
  }
  // Once more is fine, without a handle too, and so is one that never was.
  await makes.remove({ name: one.name });
  await makes.remove({ name: other.name });
  await makes.remove({ name: newName(naming) });
  if (story.ends) {
    const short = grant(3);
    const { fields } = await makes.issue(short);
    await story.may(fields, settings);
    await Bun.sleep(4000);
    await refused(() => story.may(fields, settings));
    await makes.remove(short);
  }
  if ("create" in dynamicKinds[kind].settings.shape) {
    const own = { ...story.target, rights: "own", create: "selec '{{password}}' oops;" };
    const bad = grant(60);
    const { message } = await refused(() => issuer(kind, from, own as never).issue(bad));
    expect(message).not.toContain(bad.password);
    expect(message).toContain("refused");
  }
}
async function rotates(from: any, settings: any, story: Story) {
  const turns = rotor(story.rotation!.kind, from, story.rotation!.settings as never);
  if (turns.how === "keys") return replaces(turns, settings, story);
  const [account] = story.rotation!.settings.accounts as [string];
  const [first, second] = [newPassword(), newPassword()];
  await turns.set(account, first);
  await turns.check(account, first);
  expect((await refused(() => turns.check(account, second))).status).toBe(401);
  if (turns.add && turns.drop) {
    await turns.add(account, second);
    await turns.check(account, first);
    await turns.check(account, second);
    await turns.drop(account, first);
    await turns.drop(account, first);
  } else await turns.set(account, second);
  await turns.check(account, second);
  expect((await refused(() => turns.check(account, first))).status).toBe(401);
}
/** A key beside the old one, found again by whoever never heard that it was made. */
async function replaces(keys: Keys, settings: any, { may }: Story) {
  const works = (fields: Fields) =>
    may(fields, settings).then(
      () => true,
      () => false,
    );
  const name = newName({ dash: true });
  const before = (await keys.all?.()) ?? [];
  const old = await keys.make(name);
  await keys.start?.(old.handle);
  await keys.check?.(old.fields);
  expect(await keys.find(name, before)).toEqual([old.handle]);
  const now = (await keys.all?.()) ?? [];
  const next = await keys.make(newName({ dash: true }));
  await keys.start?.(next.handle);
  await keys.check?.(next.fields);
  expect([await works(old.fields), await works(next.fields)]).toEqual([true, true]);
  expect(now).not.toContain(next.handle.id);
  await keys.remove(old.handle);
  await keys.remove(old.handle);
  for (let i = 0; i < 20 && (await works(old.fields)); i++) await Bun.sleep(500);
  expect([await works(old.fields), await works(next.fields)]).toEqual([false, true]);
  await keys.remove(next.handle);
  expect(await keys.find(name, before)).toEqual([]);
}

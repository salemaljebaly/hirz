import { ApiError, contract } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { type Access, Mistake } from "./hirz";
import { type Item, type Kubernetes, paths } from "./kubernetes";
import { current, dataOf, keep, type Outcome } from "./objects";
import type { LeaseSpec } from "./schema";

const kind = "HirzLease";
/**
 * On the Secret, so that the credential and what is known about it are
 * written at the same time. Whoever may read it may read the credential too.
 */
const mark = "hirz.dev/lease";
type Held = {
  id: string;
  expiresAt: string;
  /** How long one lasts, in milliseconds. */
  lasts: number;
  renews: boolean;
  /** What it was made for. When that is another thing now, it does not fit any more. */
  asked: string;
  /** Tells whether somebody changed the Secret by hand. */
  data: string;
  /** Those before it. They work until their own end, for pods that still have them. */
  before: { id: string; expiresAt: string }[];
};
const heldIn = (secret: Item | undefined): Held | undefined => {
  try {
    return JSON.parse(secret?.metadata.annotations?.[mark] ?? "null") ?? undefined;
  } catch {
    return;
  }
};
const digest = (data: unknown) => sha256(JSON.stringify(data)).slice(0, 32);
/** The server has said no, which is another thing than no answer. */
const isNo = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500;

/**
 * Keeps a credential that works in a Secret. It is made longer at half of its
 * time. When that cannot be done there is a new one while a third of the time
 * is left, so programs have until then to take it.
 */
export async function lease(
  cluster: Kubernetes,
  access: Access,
  object: Item,
  spec: LeaseSpec,
  log: (text: string) => void,
): Promise<Outcome> {
  const { project, dynamic, seconds, secret } = spec;
  const old = await current(cluster, kind, object, spec);
  const asked = digest([access.server, project, dynamic, seconds, secret.template]);
  let held = heldIn(old);
  const fits = held && held.asked === asked && held.data === digest(old!.data ?? {});
  const left = () => (held ? Date.parse(held.expiresAt) - Date.now() : 0);
  if (held && fits && held.renews && left() > 0 && left() <= held.lasts / 2)
    try {
      const body = seconds ? { seconds } : {};
      const { expiresAt } = await access.call(contract.dynamic.renew, { project, lease: held.id, body });
      held = { ...held, expiresAt };
    } catch (error) {
      if (!isNo(error)) throw error;
      // It was ended there. What is in the Secret opens nothing any more.
      held = { ...held, expiresAt: new Date(0).toISOString() };
    }
  let data = old?.data ?? {};
  let fresh: string | undefined;
  if (!held || !fits || left() <= held.lasts / 3) {
    const made = await access.call(contract.dynamic.lease, { project, dynamic, body: { seconds } });
    const values = Object.fromEntries(Object.entries(made.fields).map(([name, { value }]) => [name, value]));
    const { id, expiresAt, renews } = made;
    try {
      data = dataOf(spec, values);
    } catch (error) {
      // Nobody will use it, and there would be one more with every try.
      await access.call(contract.dynamic.end, { project, lease: id, body: {} }).catch(() => undefined);
      throw error;
    }
    const before = held ? [...held.before, { id: held.id, expiresAt: held.expiresAt }] : [];
    const lasts = Date.parse(expiresAt) - Date.now();
    held = { id, expiresAt, renews, lasts, asked, before, data: digest(data) };
    fresh = id;
    log(`A new credential of ${dynamic} for ${object.metadata.namespace}/${object.metadata.name}.`);
  }
  held.before = held.before.filter(({ expiresAt }) => Date.parse(expiresAt) > Date.now());
  const made = await keep(cluster, kind, object, spec, old, data, { [mark]: JSON.stringify(held) }, log).catch(
    async (error) => {
      // Somebody else may have changed the Secret first. A credential that is in no Secret would live on unseen.
      const path = paths.secret(object.metadata.namespace!, secret.name);
      const there =
        fresh &&
        (await cluster.get(path).then(
          (now) => heldIn(now)?.id ?? "",
          () => fresh,
        ));
      if (fresh && there !== fresh)
        await access.call(contract.dynamic.end, { project, lease: fresh, body: {} }).catch(() => undefined);
      throw error;
    },
  );
  const next = left() > held.lasts / 2 ? left() - held.lasts / 2 : left() - held.lasts / 3;
  return {
    message: `Works until ${held.expiresAt}`,
    more: { lease: held.id, expiresAt: held.expiresAt },
    version: made.metadata.resourceVersion,
    again: Math.max(1000, next),
    leases: [held.id, ...held.before.map(({ id }) => id)],
  };
}

/**
 * The object is gone, so nobody here needs a credential any more. The Secret
 * may be gone too by now, so `known` are those that were seen last.
 */
export async function endLeases(
  access: Access,
  { project }: { project: string },
  object: Item,
  secret: Item | undefined,
  known: string[] = [],
) {
  const held = heldIn(secret);
  const before = (held?.before ?? []).map(({ id }) => id);
  const ids = new Set([...known, object.status?.lease as string | undefined, held?.id, ...before]);
  const ended = await Promise.allSettled(
    [...ids].filter(Boolean).map((lease) => access.call(contract.dynamic.end, { project, lease: lease!, body: {} })),
  );
  if (ended.some((one) => one.status === "rejected" && !isNo(one.reason)))
    throw new Mistake("A credential ends by itself, because the server does not answer.");
}

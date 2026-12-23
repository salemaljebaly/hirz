import { afterEach, expect, test } from "bun:test";
import { controller } from "./controller";
import { type Change, type Item, type Kubernetes, KubernetesError } from "./kubernetes";

const uuid = (n: number) => `0198c6a2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const until = async (look: () => boolean) => {
  for (let i = 0; i < 200 && !look(); i++) await Bun.sleep(10);
  expect(look()).toBe(true);
};
const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

/** A server that only hands out credentials, and a cluster in memory where each write can be held up. */
function bench() {
  const alive = new Set<string>();
  let made = 0;
  /** What the server does before it ends one. */
  const at = { ending: (_: string) => {}, writing: async (_: Item) => {} };
  const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/sign-in"))
        return Response.json({ token: "hzm_test", expiresAt: later(600), machine: { id: uuid(1), name: "cluster" } });
      const id = /leases\/([^/]+)\/end$/.exec(pathname)?.[1];
      const lease = {
        ...{ dynamic: { id: uuid(2), name: "orders", kind: "postgresql" }, environment: "dev", path: "/" },
        ...{ name: "hirz_x", holder: { kind: "machine", id: uuid(1), name: "cluster" }, state: "active" },
        ...{ problem: null, renews: true, createdAt: later(0), expiresAt: later(3600), latest: later(3600) },
        endedAt: null,
      };
      if (id) {
        try {
          at.ending(id);
        } catch {
          return Response.json({ error: { code: "unavailable", message: "Not now" } }, { status: 503 });
        }
        alive.delete(id);
        return Response.json({ id, ...lease, state: "ended" });
      }
      const next = uuid(100 + ++made);
      alive.add(next);
      return Response.json(
        { id: next, ...lease, fields: { url: { value: `postgres://${next}`, secret: true } } },
        { status: 201 },
      );
    },
  });
  const secrets = new Map<string, Item>();
  let version = 1;
  const tell: Record<string, (change: Change) => void> = {};
  const write = async (_: string, body: object) => {
    const item = structuredClone(body) as Item;
    await at.writing(item);
    item.metadata.resourceVersion = String(++version);
    secrets.set(item.metadata.name, item);
    return item;
  };
  const cluster = {
    get: async (path: string) =>
      path.includes("customresourcedefinitions") ? { metadata: {} } : secrets.get(path.split("/").at(-1)!),
    list: async () => [],
    create: async (path: string, body: object) =>
      path.endsWith("/token") ? { status: { token: "from the cluster" } } : write(path, body),
    replace: write,
    patch: async (_: string, body: object) => ({ metadata: {}, ...body }),
    delete: async (path: string) => void secrets.delete(path.split("/").at(-1)!),
    watch: async (path: string, _: object, seen: (change: Change) => void, signal: AbortSignal) => {
      tell[path.split("/").at(-1)!] = seen;
      await new Promise((done) => signal.addEventListener("abort", done));
    },
  } as unknown as Kubernetes;
  const object: Item = {
    metadata: { name: "orders", namespace: "shop", uid: "1", generation: 1 },
    spec: { project: "shop", dynamic: "orders", signIn: { machine: uuid(1) }, secret: { name: "orders" } },
  };
  const stop = new AbortController();
  const options = { server: server.url.origin, otherServers: [], namespaces: [], every: 60, log: () => {} };
  const running = controller(cluster, options, stop.signal);
  ends.push(async () => {
    stop.abort();
    await running;
    server.stop(true);
  });
  /** Somebody else writes something into the Secret. */
  const byHand = () => {
    const secret = structuredClone(secrets.get("orders")!);
    secret.data = {};
    secret.metadata.resourceVersion = String(++version);
    secrets.set("orders", secret);
    tell.secrets!({ type: "MODIFIED", object: secret });
  };
  return { alive, at, secrets, object, byHand, tell: (type: Change["type"]) => tell.hirzleases!({ type, object }) };
}

test("an object that goes while its credential is being written leaves none behind", async () => {
  const { alive, at, secrets, object, tell } = bench();
  let go = () => {};
  at.writing = () => new Promise<void>((done) => (go = done));
  tell("ADDED");
  await until(() => alive.size === 1);
  await Bun.sleep(20);
  tell("DELETED");
  await Bun.sleep(20);
  go();
  await until(() => alive.size === 0);
  expect(secrets.has(object.spec.secret.name)).toBe(false);
});

test("a credential that found no place in the Secret is ended at once", async () => {
  const { alive, at, tell } = bench();
  let tries = 0;
  at.writing = async () => {
    if (++tries === 1) throw new KubernetesError(409, "Somebody else was first");
  };
  tell("ADDED");
  await until(() => tries === 2 && alive.size === 1);
});

test("the others end even when one of them cannot be ended", async () => {
  const { alive, at, secrets, byHand, tell } = bench();
  tell("ADDED");
  await until(() => secrets.size === 1);
  await Bun.sleep(20);
  byHand();
  await until(() => alive.size === 2);
  await Bun.sleep(20);
  const [first, second] = [...alive] as [string, string];
  // Not the one that is asked first, whichever that is, and only that one.
  let refused = "";
  at.ending = (id) => {
    refused ||= id;
    if (id === refused) throw new Error("The other side is away");
  };
  tell("DELETED");
  await until(() => alive.size === 1);
  expect([first, second]).toContain(refused);
});

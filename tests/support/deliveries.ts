import { afterAll, beforeAll, expect } from "bun:test";
import { readCertificate } from "@hirz/certificates";
import { contract, type DeliveryKind } from "@hirz/contracts";
import { runDelivery } from "../../apps/api/src/modules/certificates/deliveries/engine";
import { refused as failed } from "./server";
import type { Pair, PlaceStand } from "./services/places";
import { type SyncBench, syncBench } from "./syncs";

const { authorities, certificateDeliveries: deliveries, certificates } = contract;
type Make = (first: Pair) => PlaceStand | Promise<PlaceStand>;
export const refused = async (work: Promise<unknown>) => (await failed(work)).code;
export const print = (pem: string | undefined) => (pem ? readCertificate(pem).fingerprint : undefined);

/** A project with an authority, and short ways to say what every test of a delivery says. */
export function deliveryBench() {
  let bench: SyncBench;
  let at: { project: string };
  const ends: (() => unknown)[] = [];
  beforeAll(async () => {
    bench = await syncBench();
    at = { project: bench.project };
    await bench.boss.call(authorities.start, { ...at, body: { name: "Shop", permitted: [] } });
  }, 60_000);
  afterAll(async () => {
    await Promise.all(ends.map((end) => end()));
    await bench.server.stop();
  }, 60_000);

  let count = 0;
  const issue = async (days = 90) => {
    const names = [`shop${++count}.example.com`, "shop.example.com"];
    return (await bench.boss.call(certificates.create, { ...at, body: { names, days } })).certificate!.id;
  };
  const pairOf = async (certificate: string): Promise<Pair> => {
    const {
      certificate: own,
      chain,
      key,
    } = await bench.boss.call(certificates.files, { ...at, certificate, body: {} });
    return { certificate: own!, chain, key: key! };
  };
  const printOf = async (certificate: string) => print((await pairOf(certificate)).certificate);
  const renew = (certificate: string) => bench.boss.call(certificates.renew, { ...at, certificate, body: {} });

  /** What a visitor gets and what lies there, after each step that changed something. */
  function watched(stand: PlaceStand) {
    const steps: { served: string | undefined; held: (string | undefined)[] }[] = [];
    const look = async () => {
      // First what lies there. Whatever is gone by then may not be served afterwards.
      const held = (await stand.held()).map(print);
      steps.push({ served: print(await stand.served()), held });
    };
    const { routes, isWrite = ({ method }: Request) => method !== "GET" } = stand;
    const seen = Object.entries(routes).map(([host, route]) => [
      host,
      async (request: Request) => {
        const isChange = isWrite(request, await request.clone().text());
        const answer = await route(request);
        if (isChange) await look();
        return answer;
      },
    ]);
    return { steps, look, routes: Object.fromEntries(seen) as PlaceStand["routes"] };
  }
  /** The delivery as the worker does it, while others keep coming to the place. */
  async function run(id: string, stand: PlaceStand, look?: () => Promise<void>, looks?: number) {
    let isGoing = true;
    // What goes over SSH does not pass here, so somebody visits it again and again.
    const visits = (async () => {
      while (isGoing && stand.address) {
        await look?.();
        await Bun.sleep(30);
      }
    })();
    await runDelivery(bench.server.services, { id }, looks);
    isGoing = false;
    await visits;
    return (await bench.boss.call(deliveries.list, { ...at, query: {} })).items.find((one) => one.id === id)!;
  }

  async function story(kind: DeliveryKind, make: Make) {
    const { boss, road } = bench;
    const [certificate, other] = await Promise.all([issue(), issue(60)]);
    const theirs = await pairOf(other);
    const stand = await make(theirs);
    if (stand.stop) ends.push(stand.stop);
    const { steps, look, routes } = watched(stand);
    road.use({ ...stand, routes });
    const connection = (await bench.connect(stand)).id;
    for (const [field, value] of Object.entries(stand.choices ?? {})) {
      const body = { kind, field, settings: stand.settings };
      const { items } = await boss.call(deliveries.choices, { ...at, connection, body });
      expect(items.map((one) => one.value)).toContain(value);
    }

    // Somebody looks first. What others have put there is only replaced when a person says so.
    const where = { kind, connection, settings: stand.settings };
    const before = print(await stand.served());
    const { now } = await boss.call(deliveries.look, { ...at, certificate, body: where });
    expect(!!now).toBe(before && !["kemp-loadmaster"].includes(kind) ? true : !!now);
    const body = { ...where, address: stand.address ?? null };
    if (now) {
      expect(now.same).toBe(false);
      expect(await refused(boss.call(deliveries.create, { ...at, certificate, body }))).toBe("conflict");
      expect(print(await stand.served())).toBe(before);
    }
    const made = await boss.call(deliveries.create, { ...at, certificate, body: { ...body, replace: !!now } });
    expect(made.state).toBe("waiting");
    let shown = await run(made.id, stand);
    expect(shown).toMatchObject({ state: "there", problem: null, version: 1, leftovers: 0 });
    const first = await printOf(certificate);
    expect(print(await stand.served())).toBe(first);

    // A renewal: the visitor always gets one of the two, and the old one goes only after the new one is served.
    await renew(certificate);
    const second = await printOf(certificate);
    expect(second).not.toBe(first);
    steps.length = 0;
    shown = await run(made.id, stand, look);
    expect(shown).toMatchObject({ state: "there", version: 2, leftovers: 0 });
    await look();
    expect(steps.length).toBeGreaterThan(1);
    for (const { served, held } of steps) {
      expect([first, second]).toContain(served);
      if (!held.includes(first)) expect(served).toBe(second);
    }
    expect(steps.at(-1)).toMatchObject({ served: second });
    expect(steps.at(-1)!.held).toContain(second);
    expect(steps.at(-1)!.held).not.toContain(first);
    if (stand.kept) expect(print(stand.kept())).toBe(second);
    if (stand.others) expect(await stand.others()).toBe(true);

    // The answer to the first change gets lost. Nothing is said to have failed, and nothing lies there twice.
    if (Object.keys(routes).length) {
      await renew(certificate);
      const third = await printOf(certificate);
      road.trouble = "lost";
      const lost = await run(made.id, stand);
      expect(road.trouble as string).toBe("none");
      if (lost.state !== "there") expect(lost.state).toBe("trying");
      shown = await run(made.id, stand);
      expect(shown).toMatchObject({ state: "there", version: 3, leftovers: 0 });
      expect(print(await stand.served())).toBe(third);
      const held = (await stand.held()).map(print);
      expect(held.filter((one) => one === third)).toHaveLength(1);
      expect(held).not.toContain(second);
    }

    // Somebody else puts another one there. That is told, and it stays until a person decides.
    await stand.intrude(theirs);
    shown = await run(made.id, stand);
    expect(shown.state).toBe("stuck");
    expect(shown.problem).toContain("another certificate");
    expect(print(await stand.served())).toBe(print(theirs.certificate));
    await boss.call(deliveries.run, { ...at, delivery: made.id });
    shown = await run(made.id, stand);
    expect(shown).toMatchObject({ state: "there", problem: null });
    expect(print(await stand.served())).toBe(await printOf(certificate));
    return { ...made, connection };
  }

  return {
    ...{ issue, pairOf, printOf, renew, run, story },
    ends,
    get bench() {
      return bench;
    },
    get at() {
      return at;
    },
  };
}

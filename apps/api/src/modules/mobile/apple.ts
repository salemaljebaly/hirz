import { randomBytes } from "node:crypto";
import { belongs, newPair, pfxOf, readCertificate, writeRequest } from "@hirz/certificates";
import { type ApplePlan, type Body, type contract, iosNames, isProfileName } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { type AppleProfile, appStoreConnect, ProviderError } from "@hirz/providers";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import { patient, reasonOf, toRefusal } from "../connections";
import { bytesOf, daysLeft, type Held, iosIn, profileOf, soon } from "./facts";

type Asked = Body<typeof contract.mobile.applePlan>;
type Step = ApplePlan["steps"][number];
type Client = ReturnType<typeof appStoreConnect>;
type Given = { name: string; data: string };
type Profile = ReturnType<typeof profileOf>;

function clientOf(ctx: Context, held: Map<string, Held>): Client {
  const [key, keyId, issuer] = [iosNames.storeKey, iosNames.storeKeyId, iosNames.storeIssuer].map((name) => {
    const one = held.get(name);
    if (!one) throw new Refusal("invalid_request", `Bring a key of App Store Connect first: ${name} is missing.`);
    if (one.value === undefined) throw new Refusal("not_allowed", `You may not read ${name}.`);
    return one;
  }) as [Held, Held, Held];
  const pem = key.file ? bytesOf(key.value!).toString("utf8") : key.value!;
  return appStoreConnect({ keyId: keyId.value!.trim(), issuer: issuer.value!.trim(), key: pem }, ctx.services.send);
}
/** Nothing for one that cannot be read. Apple also lists what is not for apps. */
const orNothing = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {}
};
const lasts = ({ until }: { until: string }) => daysLeft(until) > soon;
const endingOf = ({ until }: { until: string }) => (daysLeft(until) <= 0 ? "ended" : "ends-soon");
const hasAll = ({ udids }: Profile, wanted: string[]) => {
  const there = new Set(udids.map((one) => one.toLowerCase()));
  return wanted.every((one) => there.has(one.toLowerCase()));
};

/**
 * What is missing here or ends soon, and where it would come from. A profile
 * that fits is brought from Apple before a new one is made. It only reads.
 */
export async function planOf(ctx: Context, asked: Asked, held: Map<string, Held>) {
  await patient(ctx.tx);
  const client = clientOf(ctx, held);
  const { kind } = asked;
  const [certificates, atApple, devices, apps] = await Promise.all([
    client.certificates(),
    client.profiles(kind),
    client.devices(),
    client.apps(),
  ]).catch(toRefusal);
  const steps: Step[] = [];
  const fine: ApplePlan["fine"] = [];
  const problems: ApplePlan["problems"] = [];
  const known = certificates.map((one) => ({
    ...one,
    fingerprint: orNothing(() => readCertificate(bytesOf(one.content)).fingerprint),
  }));

  for (const { name, udid } of asked.devices)
    if (!devices.some((one) => one.udid.toLowerCase() === udid.toLowerCase()))
      steps.push({ do: "register", what: "device", name, why: "missing" });

  const wantedFor = kind === "development" ? "development" : "distribution";
  const file = held.get(iosNames.certificate);
  const own = iosIn(held)?.certificate ?? undefined;
  const same = known.find(({ fingerprint }) => own && fingerprint === own.sha256);
  let keeps = false;
  if (file && !own) problems.push({ code: "unreadable", name: iosNames.certificate });
  else if (same && same.for !== wantedFor) problems.push({ code: "other-kind", name: own!.owner });
  else if (own && same && lasts(own)) {
    keeps = true;
    fine.push({ what: "certificate", name: own.owner, until: own.until });
  } else if (file?.from) problems.push({ code: "imported", name: file.from });
  else {
    const why = !own ? "missing" : !lasts(own) ? endingOf(own) : "not-at-apple";
    steps.push({ do: "make", what: "certificate", name: own?.owner ?? wantedFor, why });
  }

  const here = new Map<string, Profile>();
  for (const { name, value } of held.values()) {
    const one = isProfileName(name) && value ? orNothing(() => profileOf(bytesOf(value))) : undefined;
    if (one?.kind === kind) here.set(one.app, one);
  }
  const wanted = [...new Set([...here.keys(), ...asked.apps])].sort();
  if (!wanted.length) problems.push({ code: "no-app", name: "" });
  const udids =
    kind === "app-store"
      ? []
      : [
          ...new Set([
            ...devices.flatMap(({ enabled, udid }) => (enabled ? udid : [])),
            ...asked.devices.map((d) => d.udid),
          ]),
        ];
  if (kind !== "app-store" && !udids.length) problems.push({ code: "no-devices", name: "" });
  const there = atApple.flatMap((one) => {
    const profile = orNothing(() => profileOf(bytesOf(one.content)));
    return profile ? [{ ...one, profile }] : [];
  });
  const fits = (one: Profile) => keeps && lasts(one) && one.certificates.includes(own!.sha256) && hasAll(one, udids);
  const brings = new Map<string, AppleProfile>();
  for (const app of problems.some(({ code }) => code !== "no-app") ? [] : wanted) {
    if (!apps.some((one) => one.app === app)) {
      problems.push({ code: "not-registered", name: app });
      continue;
    }
    const mine = here.get(app);
    const invalid = there.some(({ uuid, valid }) => uuid === mine?.uuid && !valid);
    if (mine && fits(mine) && !invalid) {
      fine.push({ what: "profile", name: app, until: mine.until });
      continue;
    }
    const why = !mine
      ? "missing"
      : !lasts(mine)
        ? endingOf(mine)
        : invalid
          ? "invalid"
          : keeps && mine.certificates.includes(own!.sha256)
            ? "other-devices"
            : "other-certificate";
    const [ready] = there
      .filter(({ valid, profile }) => valid && profile.app === app && fits(profile))
      .sort((a, b) => (a.profile.until < b.profile.until ? 1 : -1));
    if (ready) brings.set(app, ready);
    steps.push({ do: ready ? "bring" : "make", what: "profile", name: app, why });
  }
  const hints: ApplePlan["hints"] = [];
  // Apple gives nobody the private key of a certificate, so it may be with somebody who can bring it.
  const others = known.filter((one) => one !== same && one.for === wantedFor && lasts(one));
  if (others.length && steps.some(({ do: how, what }) => how === "make" && what === "certificate"))
    hints.push({ code: "bring-certificate", names: others.map(({ name }) => name) });
  const below = apps.filter(({ app }) => !wanted.includes(app) && wanted.some((one) => app.startsWith(`${one}.`)));
  if (below.length) hints.push({ code: "more-apps", names: below.map(({ app }) => app).sort() });
  const state = [asked.environment, asked.path, kind, asked.devices, steps, problems, own?.sha256, [...brings.keys()]];
  const plan: ApplePlan = {
    id: sha256(JSON.stringify(state)).slice(0, 32),
    // A half of it would leave an app that cannot be signed.
    steps: problems.length ? [] : steps,
    fine,
    problems,
    hints,
    account: {
      apps: apps.map(({ app, name }) => ({ app, name })).sort((a, b) => (a.app < b.app ? -1 : 1)),
      certificates: known.map((one) => ({
        name: one.name,
        until: new Date(one.until).toISOString(),
        here: one === same,
      })),
      devices: devices.flatMap(({ enabled, name, udid }) => (enabled ? [{ name, udid }] : [])),
    },
  };
  return { plan, client, own: same?.id, devices, apps, brings, names: new Set(atApple.map(({ name }) => name)) };
}
type Found = Omit<Awaited<ReturnType<typeof planOf>>, "plan">;

/** When the answer was lost, Apple knows whether it is there. */
const sure = <T>(work: Promise<T>, find: () => Promise<T | undefined>): Promise<T> =>
  work.catch(async (error) => {
    const made = error instanceof ProviderError && error.unknown ? await find().catch(() => undefined) : undefined;
    if (made === undefined) throw error;
    return made;
  });

async function newCertificate(client: Client, kind: Asked["kind"]) {
  // Apple takes no other kind of key for this.
  const { key } = await newPair("rsa-2048");
  const request = writeRequest(key, { commonName: "Hirz" }, {});
  const before = new Set((await client.certificates()).map(({ id }) => id));
  const { id, content } = await sure(client.makeCertificate(kind, request), async () =>
    (await client.certificates()).find((one) => {
      if (before.has(one.id)) return false;
      const own = orNothing(() => readCertificate(bytesOf(one.content)));
      return own && belongs(key, own.pem);
    }),
  ).catch((error) => {
    if (error instanceof ProviderError && error.status === 409)
      throw new ProviderError(
        error.provider,
        409,
        "too_many",
        "Apple makes no more certificates of this kind for the team. Revoke one that nobody uses at developer.apple.com, or bring a .p12 that the team has.",
      );
    throw error;
  });
  const certificate = readCertificate(bytesOf(content));
  const password = randomBytes(24).toString("base64url");
  const bytes = await pfxOf({ certificate: certificate.pem, chain: "", key }, password, certificate.subject.commonName);
  const name = kind === "development" ? "development.p12" : "distribution.p12";
  return { id, password, file: { name, data: Buffer.from(bytes).toString("base64") } };
}

/**
 * Does what the plan says, one step after the other. It stops at the first
 * that fails, and gives back what there is until then: the private key of a
 * new certificate exists nowhere else.
 */
export async function carryOut(steps: Step[], asked: Asked, found: Found) {
  const { client, brings, names } = found;
  const { kind } = asked;
  const done: Step[] = [];
  const profiles: Given[] = [];
  let certificate: Awaited<ReturnType<typeof newCertificate>> | undefined;
  let problem: string | null = null;
  const devices = found.devices.filter(({ enabled }) => enabled).map(({ id }) => id);
  try {
    for (const step of steps) {
      if (step.what === "device") {
        const device = asked.devices.find(({ name }) => name === step.name)!;
        const isIt = ({ udid }: { udid: string }) => udid.toLowerCase() === device.udid.toLowerCase();
        const { id } = await sure(client.register(device), async () => (await client.devices()).find(isIt));
        devices.push(id);
      } else if (step.what === "certificate") certificate = await newCertificate(client, kind);
      else {
        const { name: app } = step;
        const name = nameFor(`Hirz ${app} ${kind}`, names);
        const { content } =
          brings.get(app) ??
          (await sure(
            client.makeProfile(kind, {
              name,
              app: found.apps.find((one) => one.app === app)!.id,
              certificate: certificate?.id ?? found.own!,
              devices,
            }),
            async () => (await client.profiles(kind)).find((one) => one.name === name),
          ));
        profiles.push({ name: `${app.replace(/\.\*$/, "")}.mobileprovision`, data: content });
      }
      done.push(step);
    }
  } catch (error) {
    if (!done.length) toRefusal(error);
    problem = reasonOf(error);
  }
  return { done, problem, certificate, profiles };
}
/** Two profiles of one name confuse every tool that looks for them by it. */
function nameFor(start: string, taken: Set<string>) {
  const day = new Date().toISOString().slice(0, 10);
  let name = `${start} ${day}`;
  for (let more = 2; taken.has(name); more++) name = `${start} ${day} ${more}`;
  taken.add(name);
  return name;
}

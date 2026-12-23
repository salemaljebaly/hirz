import { randomBytes } from "node:crypto";
import { Authority, newPair, pfxOf } from "@hirz/certificates";
import { androidNames, type BodyInput, contract, iosNames, isProfileName, type MobileApp } from "@hirz/contracts";
import { environments, folders, imports, secrets } from "@hirz/db";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { writeShared } from "../secrets";
import { needRoomFor } from "../secrets/change";
import { type Environment, environmentOf } from "../secrets/places";
import { type Found, Reader } from "../secrets/read";
import { carryOut, planOf } from "./apple";
import {
  androidIn,
  bytesOf,
  type Held,
  iosIn,
  keyIdIn,
  look,
  open,
  playAccountOf,
  profileOf,
  sameAlias,
} from "./facts";

const known: string[] = [...Object.values(androidNames), ...Object.values(iosNames)];
const isKnown = (name: string) => known.includes(name) || isProfileName(name);
/** More apps than this in one environment are not looked at: each costs a password to try. */
const most = 50;

/** What a build would get from this folder, with imports and references filled in. */
async function heldIn(ctx: Context, reader: Reader, environment: Environment, path: string) {
  const held = new Map<string, Held>();
  for (const row of (await reader.folder(environment, path)).values()) {
    if (!isKnown(row.name) || !ctx.project.can("secrets.list", placeOf(row))) continue;
    const { name, file, from } = row;
    try {
      held.set(name, { name, file, from, value: await reader.value(row) });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      held.set(name, { name, file, from });
    }
  }
  return held;
}
const placeOf = ({ environment, path, name, tags }: Found) => ({ environment, path, name, tags });

export async function appsIn(ctx: Context, environment: Environment): Promise<MobileApp[]> {
  const mine = and(eq(folders.environmentId, environment.id), isNull(folders.deletedAt));
  const rows = await ctx.tx
    .selectDistinct({ path: folders.path })
    .from(folders)
    .leftJoin(secrets, and(eq(secrets.folderId, folders.id), isNull(secrets.deletedAt), isNull(secrets.ownerId)))
    .leftJoin(imports, eq(imports.folderId, folders.id))
    .where(
      and(
        mine,
        or(
          inArray(secrets.name, known),
          sql`starts_with(${secrets.name}, ${`${iosNames.profile}_`})`,
          isNotNull(imports.id),
        ),
      ),
    )
    .orderBy(folders.path)
    .limit(most);
  const reader = new Reader(ctx, { personal: false, check: true });
  const apps: MobileApp[] = [];
  for (const { path } of rows) {
    const held = await heldIn(ctx, reader, environment, path);
    const app = { path, android: androidIn(held), ios: iosIn(held) };
    if (app.android || app.ios) apps.push(app);
  }
  return apps;
}

type Given = { name: string; data: string };
type Write = NonNullable<BodyInput<typeof contract.secrets.write>>["secrets"][number];
const filed = (name: string, { name: file, data }: Given): Write => ({ name, value: data, file: { name: file } });
/** The form shows it at the field, the same as a wrong field that the contract finds. */
const wrong = (field: string, problem: string) =>
  new Refusal("invalid_request", problem, { problems: [{ field: `body.${field}`, problem }] });

/** Opens what is brought, or what is there already with a new password. */
function openGiven(field: string, held: Held | undefined, given: Given | undefined, password: string | undefined) {
  const value = given?.data ?? held?.value;
  if (!value) throw wrong(field, "Choose the file.");
  const opened = open(bytesOf(value), password);
  if ("store" in opened) return opened.store;
  if (opened.problem === "unreadable") throw wrong(field, "This is not a keystore: neither PKCS #12 nor JKS.");
  throw wrong("password", password ? "The password does not open the file." : "Enter the password of the file.");
}

/** A keystore as Google Play wants it: its key signs for longer than any app lives. */
async function newKeystore(owner: string) {
  const { key } = await newPair("rsa-4096");
  const more = { pathLength: 0, key };
  const { certificate } = await Authority.make({ commonName: owner, organization: owner }, "rsa-4096", 10_000, more);
  const password = randomBytes(24).toString("base64url");
  const bytes = await pfxOf({ certificate, chain: "", key }, password, "upload");
  return { file: { name: "upload.keystore", data: Buffer.from(bytes).toString("base64") }, password };
}

/** `IOS_PROFILE` for the first app. The others are named after theirs, and a new one takes the place of the old one. */
function profileWrites(files: Given[], held: Map<string, Held>): Write[] {
  const place = (value: string) => {
    const { app, kind } = profileOf(bytesOf(value));
    return `${app} ${kind}`;
  };
  const there = new Map<string, string>();
  for (const { name, value } of held.values())
    if (isProfileName(name) && value) {
      try {
        there.set(place(value), name);
      } catch {}
    }
  return files.map((file, at) => {
    let wanted: string;
    try {
      wanted = place(file.data);
    } catch {
      throw wrong(`profiles.${at}`, `${file.name} is not a provisioning profile.`);
    }
    const taken = new Set([...there.values(), ...held.keys()]);
    const more = `${iosNames.profile}_${wanted.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
    const name = there.get(wanted) ?? (taken.has(iosNames.profile) ? more : iosNames.profile);
    there.set(wanted, name);
    return filed(name, file);
  });
}

export function mobileModule(api: Api) {
  /** Nobody checks a new password against a file that they may not read. */
  const start = async (ctx: Context, body: { environment: string; path: string }) => {
    const environment = await environmentOf(ctx, body.environment);
    const [folder] = await ctx.tx
      .select({ id: folders.id })
      .from(folders)
      .innerJoin(environments, eq(environments.id, folders.environmentId))
      .where(and(eq(environments.id, environment.id), eq(folders.path, body.path), isNull(folders.deletedAt)));
    const reader = new Reader(ctx, { personal: false, check: true });
    return { environment, held: folder ? await heldIn(ctx, reader, environment, body.path) : new Map<string, Held>() };
  };
  const save = async (
    ctx: Context,
    environment: Environment,
    { path, message }: { path: string; message: string },
    writes: Write[],
    held: Map<string, Held>,
    title: string,
  ) => {
    // What is the same already would only make a version that says nothing.
    const changed = writes.filter(({ name, value, file }) => {
      const old = held.get(name);
      return old?.value !== value || (old?.file?.name ?? "") !== (file?.name ?? "");
    });
    if (!changed.length) return { commit: null, secrets: [], request: null };
    return writeShared(ctx, environment, path, changed, message || title);
  };
  api.group("mobile", contract.mobile, {
    show: async (ctx, { query }) => ({ apps: await appsIn(ctx, await environmentOf(ctx, query.environment)) }),
    check: async (_, { body }) => look(body.file.name, bytesOf(body.file.data), body.password || undefined),
    android: async (ctx, { body }) => {
      const { environment, held } = await start(ctx, body);
      const names = androidNames;
      const writes: Write[] = [];
      if (body.play) {
        if (!playAccountOf(bytesOf(body.play.data)))
          throw wrong("play", "This is not the JSON key of a Google service account.");
        writes.push(filed(names.play, body.play));
      }
      if (body.make) {
        if (body.keystore || held.has(names.keystore))
          throw new Refusal(
            "already_exists",
            "There is a keystore here already. An app that is in a store has to keep its own.",
          );
        const { file, password } = await newKeystore(body.make.owner);
        for (const [name, value] of [
          [names.password, password],
          [names.alias, "upload"],
          [names.keyPassword, password],
        ] as const)
          writes.push({ name, value });
        writes.unshift(filed(names.keystore, file));
      } else if (body.keystore || body.password || body.alias || body.keyPassword) {
        const password = body.password || held.get(names.password)?.value;
        const store = openGiven("keystore", held.get(names.keystore), body.keystore, password);
        const aliases = store.entries.flatMap(({ alias }) => alias ?? []);
        const only = aliases.length === 1 ? aliases[0] : undefined;
        const asked = body.alias || (body.keystore ? only : held.get(names.alias)?.value) || only;
        const entry = store.entries.find(({ alias }) => sameAlias(alias, asked));
        if (!aliases.length) throw wrong("keystore", "There is no key in this keystore.");
        if (!entry)
          throw wrong("alias", asked ? `The keystore has no key ${asked}.` : `Choose one of ${aliases.join(", ")}.`);
        const keyPassword =
          body.keyPassword || (body.keystore ? password : held.get(names.keyPassword)?.value) || password;
        try {
          entry.open(keyPassword!);
        } catch {
          throw wrong("keyPassword", "The password does not open the key.");
        }
        if (body.keystore) writes.push(filed(names.keystore, body.keystore));
        writes.push(
          { name: names.password, value: password! },
          { name: names.alias, value: entry.alias! },
          { name: names.keyPassword, value: keyPassword! },
        );
      }
      return save(ctx, environment, body, writes, held, "Signing of the Android app");
    },
    ios: async (ctx, { body }) => {
      const { environment, held } = await start(ctx, body);
      const names = iosNames;
      const writes: Write[] = [];
      if (body.certificate || body.password) {
        const password = body.password ?? held.get(names.password)?.value ?? "";
        const store = openGiven("certificate", held.get(names.certificate), body.certificate, password);
        if (!store.entries.some(({ certificate }) => certificate))
          throw wrong(
            "certificate",
            "There is no private key in this file. Export the certificate together with its key.",
          );
        if (body.certificate) writes.push(filed(names.certificate, body.certificate));
        writes.push({ name: names.password, value: password });
      }
      writes.push(...profileWrites(body.profiles, held));
      if (body.storeKey) {
        if (look(body.storeKey.name, bytesOf(body.storeKey.data)).kind !== "store-key")
          throw wrong("storeKey", "This is not a key of App Store Connect. It ends in .p8.");
        writes.push(filed(names.storeKey, body.storeKey));
      }
      const keyId = body.storeKeyId || (body.storeKey && keyIdIn(body.storeKey.name));
      if (keyId) writes.push({ name: names.storeKeyId, value: keyId });
      if (body.storeIssuer) writes.push({ name: names.storeIssuer, value: body.storeIssuer });
      return save(ctx, environment, body, writes, held, "Signing of the iOS app");
    },
    applePlan: async (ctx, { body }) => {
      const { held } = await start(ctx, body);
      return (await planOf(ctx, body, held)).plan;
    },
    apple: async (ctx, { body }) => {
      // Two at once would each make a certificate, and Apple gives a team only a few.
      const { id } = ctx.project.row;
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`apple/${id}`}, 0))`);
      const { environment, held } = await start(ctx, body);
      const { plan, ...found } = await planOf(ctx, body, held);
      if (plan.id !== body.plan)
        throw new Refusal("conflict", "Something changed since you looked at the plan. Look at it again.", { plan });
      const names = [iosNames.certificate, iosNames.password, iosNames.profile];
      // After Apple has made a certificate it is too late to find out that it may not be kept.
      for (const name of names)
        ctx.project.need("secrets.write", { environment: environment.slug, path: body.path, name, tags: [] });
      await needRoomFor(ctx, environment, body.path, names);
      const { done, problem, certificate, profiles } = await carryOut(plan.steps, body, found);
      const writes: Write[] = certificate
        ? [filed(iosNames.certificate, certificate.file), { name: iosNames.password, value: certificate.password }]
        : [];
      writes.push(...profileWrites(profiles, held));
      const saved = await save(ctx, environment, body, writes, held, "Signing files from Apple");
      return { ...saved, done, problem };
    },
  });
}

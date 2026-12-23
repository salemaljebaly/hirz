import { randomBytes } from "node:crypto";
import {
  type AlgorithmName,
  type Authenticator,
  CannotOpen,
  type Cipher,
  NotThisKey,
  sameBytes,
  sha256,
} from "@hirz/crypto";
import { type KmipRecord, kmsKeys, kmsVersions } from "@hirz/db";
import {
  type Attribute,
  algorithmNumbers,
  attribute,
  attributesIn,
  bytes,
  date,
  decode,
  encode,
  enumeration,
  Fields,
  gcm,
  type Item,
  integer,
  KmipError,
  links,
  namesIn,
  type Operation,
  operations,
  rawFormat,
  readAttribute,
  settingOf,
  states,
  structure,
  symmetricKey,
  text,
  usages,
  type Version,
  versions,
  writeAttributes,
  writeNames,
} from "@hirz/kmip";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import {
  addVersion,
  after,
  algorithmOf,
  enough,
  type KeyRow,
  openMaterial,
  stageOf,
  type Uses,
  type VersionRow,
} from "../keys/engine";

export type Client = { id: string; orgId: string; projectId: string; name: string };
export type Call = { uses: Uses; client: Client; version: Version; payload: Fields; placeholder?: string | undefined };
/** `placeholder` is the key that the next operation of the same message means when it names none. */
export type Answer = { items: (Item | undefined | false)[]; placeholder?: string };
type Row = KeyRow & { kmip: KmipRecord };
type Handler = {
  /** How it stands in the audit log: the same words as when a person does it. Nothing for what only looks. */
  action?: string;
  run(ctx: Context, call: Call): Promise<Answer>;
};

const kinds: { name: AlgorithmName; algorithm: number; bits: number }[] = [
  { name: "aes-256-gcm", algorithm: algorithmNumbers.aes, bits: 256 },
  { name: "aes-128-gcm", algorithm: algorithmNumbers.aes, bits: 128 },
  { name: "hmac-sha256", algorithm: algorithmNumbers.hmacSha256, bits: 256 },
  { name: "hmac-sha384", algorithm: algorithmNumbers.hmacSha384, bits: 384 },
  { name: "hmac-sha512", algorithm: algorithmNumbers.hmacSha512, bits: 512 },
];
const isCipher = (algorithm: number) => algorithm === algorithmNumbers.aes;
const most = { attributes: 100, bytes: 4096, found: 1000 };
const denied = (message: string) => new KmipError("permissionDenied", message);
const invalid = (message: string) => new KmipError("invalidField", message);

const stored = ({ name, value }: Attribute) => ({ name, value: encode(value).toString("base64") });
const opened = (row: Row): Attribute[] =>
  row.kmip.attributes.map(({ name, value }) => ({ name, value: decode(Buffer.from(value, "base64")) }));
const valueIn = <T>(attributes: Attribute[], name: string) =>
  attributes.find((one) => one.name === name)?.value.value as T | undefined;

/** When a key begins and when it ends. Its stage depends on them, so they are not kept with the others. */
const isPeriod = (name: string) => name === "Activation Date" || name === "Deactivation Date";

/** Puts what a client says about a key into its record, and refuses what is not for it to say. */
function put(record: KmipRecord, { name, value }: Attribute, making = false) {
  const setting = settingOf(name);
  if (setting === "ours" || (setting === "first" && !making)) throw denied(`The server sets the attribute ${name}.`);
  if (isPeriod(name)) {
    const field = name === "Activation Date" ? "activatesAt" : "deactivatesAt";
    const before = record[field];
    if (before && Date.parse(before) <= Date.now()) throw denied(`The ${name} is over, so it cannot be changed.`);
    record[field] = (value.value as Date).toISOString();
    if (record.activatesAt && record.deactivatesAt && record.deactivatesAt < record.activatesAt)
      throw invalid("A key cannot end before it begins.");
    return;
  }
  const next = stored({ name, value });
  if (next.value.length > most.bytes) throw invalid(`The attribute ${name} is too long.`);
  const same = record.attributes.filter((one) => one.name === name);
  if (same.some((one) => one.value === next.value)) throw invalid(`The key has this ${name} already.`);
  if (setting !== "many" && same.length) throw invalid(`A key has one ${name} only.`);
  if (record.attributes.length >= most.attributes) throw invalid("The key has too many attributes.");
  record.attributes.push(next);
}
/** Whether the key itself may be fetched. It can be taken back, and never given again. */
const mayLeave = (attributes: Attribute[]) =>
  valueIn(attributes, "Extractable") !== false && valueIn(attributes, "Sensitive") !== true;

const at = (value: string | null | undefined) => value && new Date(value);
function described(row: Row): Attribute[] {
  const { kmip } = row;
  const { algorithm } = kinds.find(({ name }) => name === row.kind)!;
  const dates = {
    "Initial Date": row.createdAt,
    "Activation Date": at(kmip.activatesAt),
    "Deactivation Date": at(kmip.deactivatesAt),
    "Destroy Date": row.removeAt && at(kmip.changedAt),
    "Compromise Occurrence Date": at(kmip.compromiseOccurredAt),
    "Compromise Date": at(kmip.compromisedAt),
    "Last Change Date": at(kmip.changedAt),
  } as const;
  return [
    attribute("Unique Identifier", text("uniqueIdentifier", row.id)),
    attribute("Object Type", enumeration("objectType", symmetricKey)),
    attribute("Cryptographic Algorithm", enumeration("cryptographicAlgorithm", algorithm)),
    attribute("Cryptographic Length", integer("cryptographicLength", kmip.bits)),
    attribute("State", enumeration("state", states[stageOf(row)])),
    ...Object.entries(dates).flatMap(([name, value]) =>
      value ? attribute(name as keyof typeof dates, date("initialDate", value)) : [],
    ),
    ...(kmip.reason
      ? [
          attribute(
            "Revocation Reason",
            structure(
              "revocationReason",
              enumeration("revocationReasonCode", kmip.reason.code),
              kmip.reason.message !== undefined && text("revocationMessage", kmip.reason.message),
            ),
          ),
        ]
      : []),
    ...opened(row),
  ];
}

const mine = ({ client }: Call) => and(eq(kmsKeys.kmipClientId, client.id), eq(kmsKeys.projectId, client.projectId));
const idIn = ({ payload, placeholder }: Call): string => {
  const [item] = payload.all("uniqueIdentifier");
  // In 2.x a client may say "the one from before" in words.
  if (item && typeof item.value === "string") return item.value;
  if (!placeholder) throw new KmipError("missingData", "No key is named.");
  return placeholder;
};
async function find(ctx: Context, call: Call, lock = false): Promise<Row> {
  const id = idIn(call);
  const query = ctx.tx
    .select()
    .from(kmsKeys)
    .where(and(mine(call), sql`${kmsKeys.id}::text = ${id.toLowerCase()}`));
  const [row] = await (lock ? query.for("update") : query);
  if (!row?.kmip) throw new KmipError("itemNotFound", "There is no such key.");
  ctx.note({ target: row.name });
  return row as Row;
}
const there = (row: Row) => {
  if (row.removeAt) throw new KmipError("itemNotFound", "This key was destroyed.");
  if (row.state === "off") throw denied("Somebody turned this key off in Hirz.");
  return row;
};
const versionOf = async (ctx: Context, row: Row): Promise<VersionRow> => {
  const [version] = await ctx.tx
    .select()
    .from(kmsVersions)
    .where(and(eq(kmsVersions.keyId, row.id), eq(kmsVersions.version, row.version)));
  return version!;
};
const save = async (ctx: Context, row: Row, change: Partial<KmipRecord>, rest: Partial<KeyRow> = {}) => {
  const kmip = { ...row.kmip, ...change, changedAt: new Date().toISOString() };
  await ctx.tx
    .update(kmsKeys)
    .set({ ...rest, kmip })
    .where(eq(kmsKeys.id, row.id));
};
const uid = (row: Pick<KeyRow, "id">) => text("uniqueIdentifier", row.id);

/** A name of KMIP may be anything, or not be there. Ours is for addresses and commands. */
const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, 50)
    .replace(/-$/, "");
const named = (attributes: Attribute[], { client }: Call) => {
  const first = attributes.find(({ name }) => name === "Name");
  const said = first && new Fields(first.value).text("nameValue");
  return slugOf(said ?? "") || slugOf(client.name) || "kmip";
};
async function needFreeNames(ctx: Context, call: Call, record: KmipRecord) {
  for (const one of record.attributes.filter(({ name }) => name === "Name")) {
    const taken = await ctx.tx.$count(
      kmsKeys,
      and(mine(call), isNull(kmsKeys.removeAt), sql`${kmsKeys.kmip}->'attributes' @> ${JSON.stringify([one])}::jsonb`),
    );
    if (taken) throw invalid("There is a key with this Name already.");
  }
}
async function make(ctx: Context, call: Call, attributes: Attribute[], given?: Buffer): Promise<Row> {
  const algorithm = valueIn<number>(attributes, "Cryptographic Algorithm");
  if (algorithm === undefined) throw new KmipError("missingData", "The Cryptographic Algorithm is missing.");
  const said = valueIn<number>(attributes, "Cryptographic Length");
  const bits = given ? given.length * 8 : said;
  // HMAC takes keys of many lengths. We make each as long as its hash, and take others along.
  const kind = kinds.find(
    (one) =>
      one.algorithm === algorithm && (bits === undefined || one.bits === bits || (given && !isCipher(algorithm))),
  );
  if (!kind || (said !== undefined && said !== (bits ?? kind.bits)))
    throw invalid("The keys here are AES with 128 or 256 bits, and HMAC with SHA-256, SHA-384 or SHA-512.");
  const record: KmipRecord = { attributes: [], bits: bits ?? kind.bits, changedAt: new Date().toISOString() };
  const used = isCipher(algorithm) ? usages.encrypt | usages.decrypt : usages.macGenerate | usages.macVerify;
  if (valueIn(attributes, "Cryptographic Usage Mask") === undefined)
    put(record, attribute("Cryptographic Usage Mask", integer("cryptographicUsageMask", used)), true);
  for (const one of attributes)
    if (one.name !== "Cryptographic Algorithm" && one.name !== "Cryptographic Length") put(record, one, true);
  await needFreeNames(ctx, call, record);

  let material: Buffer | undefined;
  try {
    material = given && algorithmOf(kind.name).read(given);
  } catch (error) {
    if (error instanceof NotThisKey) throw invalid(error.message);
    throw error;
  }
  const name = named(attributes, call);
  for (const slug of [name, `${name}-${randomBytes(4).toString("hex")}`]) {
    const [row] = await ctx.tx
      .insert(kmsKeys)
      .values({
        ...{ orgId: ctx.org.id, projectId: ctx.project.row.id, name: slug, kind: kind.name },
        ...{ exportable: mayLeave(attributes), kmipClientId: call.client.id, kmip: record },
      })
      .onConflictDoNothing()
      .returning();
    if (!row) continue;
    await addVersion(ctx, row, 1, material);
    ctx.note({ target: slug, kind: kind.name, imported: !!given });
    return row as Row;
  }
  throw new Error("No free name was found for a key.");
}
const needSymmetric = ({ payload }: Call) => {
  if (payload.enumeration("objectType") !== symmetricKey)
    throw new KmipError("invalidField", "Only symmetric keys are kept here.");
};

type Use = { mask: number; making: boolean; verb: string };
/** A key that works with data here, once it is allowed to. */
async function ready<T extends Cipher | Authenticator>(
  ctx: Context,
  call: Call,
  use: T["use"],
  { mask, making, verb }: Use,
) {
  const row = there(await find(ctx, call));
  const algorithm = algorithmOf(row.kind);
  if (algorithm.use !== use) throw invalid(`This key does not ${verb}.`);
  if (!((valueIn<number>(opened(row), "Cryptographic Usage Mask") ?? 0) & mask))
    throw denied(`The usage mask of this key does not let it ${verb}.`);
  const stage = stageOf(row);
  // What a key made can still be opened after it ended. Nothing new is made with it.
  if (stage === "preActive" || (making && stage !== "active")) throw denied("This key is not active.");
  const version = await versionOf(ctx, row);
  if (making && version.uses > enough)
    throw denied("This key was used as often as is safe. Make a new one with ReKey.");
  call.uses.add(row, version.version);
  return { row, algorithm: algorithm as T, material: await openMaterial(ctx, row, version) };
}
/** The one way that we encrypt. What a client asks for is taken from the request, or from the key. */
const needGcm = ({ payload }: Call, row: Row) => {
  if (payload.has("initIndicator") || payload.has("finalIndicator") || payload.has("correlationValue"))
    throw new KmipError("featureNotSupported", "Send all of it in one message.");
  const own = opened(row).find(({ name }) => name === "Cryptographic Parameters");
  const parameters = payload.has("cryptographicParameters")
    ? payload.in("cryptographicParameters")
    : new Fields(own?.value);
  const mode = parameters.enumeration("blockCipherMode");
  if (mode !== undefined && mode !== gcm)
    throw new KmipError("featureNotSupported", "Keys encrypt here with GCM only.");
  const tag = parameters.integer("tagLength");
  if (tag !== undefined && tag !== 16) throw new KmipError("featureNotSupported", "The tag has 16 bytes.");
};
const needHash = ({ payload }: Call, row: Row) => {
  const asked = payload.in("cryptographicParameters").enumeration("cryptographicAlgorithm");
  if (asked !== undefined && asked !== kinds.find(({ name }) => name === row.kind)!.algorithm)
    throw invalid("This key is for another algorithm.");
};
const NONCE = 12;
const TAG = 16;
/** Before 1.4 there was no field for the tag, so it stands at the end of the data, as in most libraries. */
const hasTag = ({ major, minor }: Version) => major > 1 || minor >= 4;

const revealed = (row: Row, material: Buffer) =>
  structure(
    "symmetricKey",
    structure(
      "keyBlock",
      enumeration("keyFormatType", rawFormat),
      structure("keyValue", bytes("keyMaterial", material)),
      enumeration("cryptographicAlgorithm", kinds.find(({ name }) => name === row.kind)!.algorithm),
      integer("cryptographicLength", row.kmip.bits),
    ),
  );

/** One attribute of a key is changed: the record before and after, and what 1.x wants to hear back. */
const changing = (work: (record: KmipRecord, call: Call) => Attribute | undefined): Handler => ({
  action: "keys.update",
  async run(ctx, call) {
    const row = there(await find(ctx, call, true));
    const record: KmipRecord = structuredClone(row.kmip);
    const before = opened(row);
    const changed = work(record, call);
    const now = record.attributes.map(({ name, value }) => ({ name, value: decode(Buffer.from(value, "base64")) }));
    if (!mayLeave(before) && mayLeave(now)) throw denied("A key that may not leave stays so for ever.");
    if (changed?.name === "Name") {
      const known = new Set(row.kmip.attributes.map(({ value }) => value));
      await needFreeNames(ctx, call, {
        ...record,
        attributes: record.attributes.filter(({ value }) => !known.has(value)),
      });
    }
    await save(ctx, row, record, { exportable: mayLeave(now) });
    ctx.note({ attribute: changed?.name });
    return {
      items: [uid(row), ...(call.version.major === 1 && changed ? writeAttributes([changed], call.version) : [])],
    };
  },
});
/** Which of the values with this name is meant: 1.x counts them, 2.x says the value. */
function placeOf(record: KmipRecord, name: string, { payload }: Call, index: number | undefined) {
  const same = record.attributes.filter((one) => one.name === name);
  const [current] = payload.all("currentAttribute").flatMap((one) => new Fields(one).items);
  const meant = current ? same.find(({ value }) => value === stored(readAttribute(current)).value) : same[index ?? 0];
  if (!meant) throw new KmipError("itemNotFound", `The key has no such ${name}.`);
  return record.attributes.indexOf(meant);
}
const newIn = ({ payload, version }: Call): Attribute => {
  const [item] =
    version.major === 1
      ? payload.all("attribute")
      : payload.all("newAttribute").flatMap((one) => new Fields(one).items);
  if (!item) throw new KmipError("missingData", "The attribute is missing.");
  return readAttribute(item);
};
const replace = (record: KmipRecord, call: Call) => {
  const next = newIn(call);
  const setting = settingOf(next.name);
  if (setting === "ours" || setting === "first" || isPeriod(next.name)) {
    put(record, next);
    return next;
  }
  const [item] = call.payload.all("attribute");
  const place = placeOf(record, next.name, call, item && new Fields(item).integer("attributeIndex"));
  record.attributes.splice(place, 1);
  put(record, next);
  // It stays where it was, so the numbers of the others stay right.
  record.attributes.splice(place, 0, record.attributes.pop()!);
  return next;
};

export const handlers: Partial<Record<Operation, Handler>> = {
  create: {
    action: "keys.create",
    async run(ctx, call) {
      needSymmetric(call);
      const row = await make(ctx, call, attributesIn(call.payload));
      return { items: [enumeration("objectType", symmetricKey), uid(row)], placeholder: row.id };
    },
  },
  register: {
    action: "keys.create",
    async run(ctx, call) {
      needSymmetric(call);
      const block = call.payload.in("symmetricKey").in("keyBlock");
      if (block.has("keyWrappingData")) throw new KmipError("featureNotSupported", "Send the key without wrapping.");
      if (block.has("keyCompressionType"))
        throw new KmipError("keyCompressionTypeNotSupported", "Send the key without compression.");
      if (block.enumeration("keyFormatType") !== rawFormat)
        throw new KmipError("keyFormatTypeNotSupported", "Send the key in the format Raw.");
      const value = block.in("keyValue");
      const material = value.need(value.bytes("keyMaterial"), "keyMaterial");
      const attributes = attributesIn(call.payload);
      // The block says some of it as well. Twice is fine when it is the same.
      for (const [name, tag] of [
        ["Cryptographic Algorithm", "cryptographicAlgorithm"],
        ["Cryptographic Length", "cryptographicLength"],
      ] as const) {
        const [item] = block.all(tag);
        const said = valueIn(attributes, name);
        if (item && said !== undefined && said !== item.value) throw invalid(`The ${name} is there twice and differs.`);
        if (item && said === undefined) attributes.push(attribute(name, item));
      }
      const row = await make(ctx, call, attributes, material);
      return { items: [uid(row)], placeholder: row.id };
    },
  },
  /** Another key in the place of the first one. It takes over the names, and each says what became of the other. */
  rekey: {
    action: "keys.create",
    async run(ctx, call) {
      const old = there(await find(ctx, call, true));
      if (stageOf(old) === "compromised") throw denied("This key was compromised. Make a new one.");
      const asked = attributesIn(call.payload);
      const { algorithm } = kinds.find(({ name }) => name === old.kind)!;
      const linkType = (one: Attribute) => one.name === "Link" && new Fields(one.value).enumeration("linkType");
      const link = (type: number, to: string) =>
        attribute("Link", structure("link", enumeration("linkType", type), text("linkedObjectIdentifier", to)));
      const kept = opened(old).filter((one) => !linkType(one));
      const names = kept.filter(({ name }) => name === "Name").map(stored);
      const others = old.kmip.attributes.filter(
        ({ name, value }) =>
          name !== "Name" &&
          !(name === "Link" && linkType({ name, value: decode(Buffer.from(value, "base64")) }) === links.replacement),
      );
      if (names.length) await save(ctx, old, { attributes: others });
      const offset = call.payload.all("offset")[0]?.value;
      const activatesAt = typeof offset === "number" ? new Date(Date.now() + offset * 1000) : at(old.kmip.activatesAt);
      const same = new Set(asked.map(({ name }) => name));
      const row = await make(ctx, call, [
        attribute("Cryptographic Algorithm", enumeration("cryptographicAlgorithm", algorithm)),
        attribute("Cryptographic Length", integer("cryptographicLength", kinds.find((k) => k.name === old.kind)!.bits)),
        ...kept.filter(({ name }) => !same.has(name)),
        ...(activatesAt && !same.has("Activation Date")
          ? [attribute("Activation Date", date("activationDate", activatesAt))]
          : []),
        link(links.replaced, old.id),
        ...asked.filter(({ name }) => name !== "Cryptographic Algorithm" && name !== "Cryptographic Length"),
      ]);
      await save(ctx, old, { attributes: [...others, stored(link(links.replacement, row.id))] });
      ctx.note({ replaces: old.name });
      return { items: [uid(row)], placeholder: row.id };
    },
  },
  locate: {
    async run(ctx, call) {
      const { payload, version } = call;
      const asked = attributesIn(payload);
      const own = asked.filter(({ name }) => settingOf(name) !== "ours" && name !== "Cryptographic Algorithm");
      const plain = own.filter(({ name }) => name !== "Cryptographic Length" && !isPeriod(name));
      const algorithm = valueIn<number>(asked, "Cryptographic Algorithm");
      const rows = (await ctx.tx
        .select()
        .from(kmsKeys)
        .where(
          and(
            mine(call),
            isNull(kmsKeys.removeAt),
            algorithm === undefined
              ? undefined
              : inArray(kmsKeys.kind, ["", ...kinds.flatMap((one) => (one.algorithm === algorithm ? one.name : []))]),
            plain.length
              ? sql`${kmsKeys.kmip}->'attributes' @> ${JSON.stringify(plain.map(stored))}::jsonb`
              : undefined,
          ),
        )
        .orderBy(desc(kmsKeys.createdAt), desc(kmsKeys.id))
        .limit(10_000)) as Row[];
      const rest = asked.filter((one) => !plain.includes(one) && one.name !== "Cryptographic Algorithm");
      const fits = (row: Row) => {
        const all = described(row);
        return [...new Set(rest.map(({ name }) => name))].every((name) => {
          const wanted = rest.filter((one) => one.name === name).map(({ value }) => value.value);
          const has = valueIn<Item["value"]>(all, name);
          if (has === undefined) return false;
          // Two dates mean the time between them.
          if (has instanceof Date) {
            const times = wanted.map((one) => (one as Date).getTime()).sort((a, b) => a - b);
            const second = Math.floor(has.getTime() / 1000) * 1000;
            return second >= times[0]! && second <= times.at(-1)!;
          }
          return wanted.every((one) => one === has);
        });
      };
      const found = rest.length ? rows.filter(fits) : rows;
      const from = Math.max(payload.integer("offsetItems") ?? 0, 0);
      const limit = Math.min(Math.max(payload.integer("maximumItems") ?? most.found, 0), most.found);
      const shown = found.slice(from, from + limit);
      return {
        items: [version.major * 10 + version.minor >= 13 && integer("locatedItems", found.length), ...shown.map(uid)],
        ...(shown.length === 1 && { placeholder: shown[0]!.id }),
      };
    },
  },
  get: {
    action: "keys.export",
    async run(ctx, call) {
      const row = there(await find(ctx, call));
      const { payload } = call;
      if (payload.has("keyWrappingSpecification") || payload.has("keyCompressionType"))
        throw new KmipError("featureNotSupported", "A key is given as it is, inside of this encrypted connection.");
      if ((payload.enumeration("keyFormatType") ?? rawFormat) !== rawFormat)
        throw new KmipError("keyFormatTypeNotSupported", "A key is given in the format Raw.");
      if (!row.exportable) throw denied("This key was made to stay here.");
      const version = await versionOf(ctx, row);
      call.uses.add(row, version.version);
      return {
        items: [
          enumeration("objectType", symmetricKey),
          uid(row),
          revealed(row, await openMaterial(ctx, row, version)),
        ],
      };
    },
  },
  getAttributes: {
    async run(ctx, call) {
      const row = await find(ctx, call);
      const names = namesIn(call.payload);
      const all = described(row);
      if (!row.removeAt && (!names.length || names.includes("Digest"))) {
        const material = await openMaterial(ctx, row, await versionOf(ctx, row));
        const print = bytes("digestValue", Buffer.from(sha256(material), "hex"));
        const [hash, format] = [enumeration("hashingAlgorithm", 6), enumeration("keyFormatType", rawFormat)];
        all.push(attribute("Digest", structure("digest", hash, print, format)));
      }
      const wanted = names.length ? all.filter(({ name }) => names.includes(name)) : all;
      return { items: [uid(row), ...writeAttributes(wanted, call.version)] };
    },
  },
  getAttributeList: {
    async run(ctx, call) {
      const row = await find(ctx, call);
      const names = [...described(row).map(({ name }) => name), "Digest"];
      return { items: [uid(row), ...writeNames(names, call.version)] };
    },
  },
  addAttribute: changing((record, call) => {
    const next = newIn(call);
    const field = { "Activation Date": record.activatesAt, "Deactivation Date": record.deactivatesAt }[next.name];
    if (field) throw invalid(`A key has one ${next.name} only.`);
    put(record, next);
    return next;
  }),
  modifyAttribute: changing(replace),
  /** 2.x: whatever was there before. */
  setAttribute: changing((record, call) => {
    const next = newIn(call);
    if (settingOf(next.name) === "many") throw invalid(`A key can have many ${next.name}. Add it, or change one.`);
    record.attributes = record.attributes.filter(({ name }) => name !== next.name || settingOf(name) === "first");
    put(record, next);
    return next;
  }),
  deleteAttribute: changing((record, call) => {
    const { payload } = call;
    const [current] = payload.all("currentAttribute").flatMap((one) => new Fields(one).items);
    const name = current ? readAttribute(current).name : namesIn(payload)[0];
    if (!name) throw new KmipError("missingData", "The attribute is missing.");
    const setting = settingOf(name);
    if (setting === "ours" || setting === "first" || isPeriod(name))
      throw denied(`The attribute ${name} cannot be taken away.`);
    if (payload.has("attributeReference")) {
      const [first] = record.attributes.filter((one) => one.name === name);
      if (!first) throw new KmipError("itemNotFound", `The key has no ${name}.`);
      record.attributes = record.attributes.filter((one) => one.name !== name);
      return { name, value: decode(Buffer.from(first.value, "base64")) };
    }
    const [gone] = record.attributes.splice(placeOf(record, name, call, payload.integer("attributeIndex")), 1);
    return { name, value: decode(Buffer.from(gone!.value, "base64")) };
  }),
  activate: {
    action: "keys.update",
    async run(ctx, call) {
      const row = there(await find(ctx, call, true));
      if (stageOf(row) !== "preActive") throw denied("Only a key that was never active can be activated.");
      await save(ctx, row, { activatesAt: new Date().toISOString() });
      ctx.note({ kmip: "active" });
      return { items: [uid(row)] };
    },
  },
  revoke: {
    action: "keys.update",
    async run(ctx, call) {
      const row = await find(ctx, call, true);
      const reason = call.payload.in("revocationReason");
      const code = reason.need(reason.enumeration("revocationReasonCode"), "revocationReasonCode");
      const message = reason.text("revocationMessage")?.slice(0, 1000);
      const why = { reason: { code, ...(message !== undefined && { message }) } };
      const now = new Date();
      const compromised = code === 2 || code === 3;
      if (compromised) {
        const occurred = call.payload.date("compromiseOccurrenceDate") ?? now;
        await save(ctx, row, {
          ...why,
          compromisedAt: now.toISOString(),
          compromiseOccurredAt: occurred.toISOString(),
        });
      } else {
        if (stageOf(there(row)) !== "active") throw denied("Only an active key can be ended.");
        await save(ctx, row, { ...why, deactivatesAt: now.toISOString() });
      }
      ctx.note({ kmip: compromised ? "compromised" : "deactivated" });
      return { items: [uid(row)] };
    },
  },
  /** For the client it is gone at once. Here it can be brought back for thirty days, because its data goes with it. */
  destroy: {
    action: "keys.delete",
    async run(ctx, call) {
      const row = await find(ctx, call, true);
      if (row.removeAt) throw new KmipError("itemNotFound", "This key was destroyed.");
      if (stageOf(row) === "active") throw denied("The key is active. Revoke it first.");
      const days = 30;
      await save(ctx, row, {});
      const [gone] = await ctx.tx
        .update(kmsKeys)
        .set({ removeAt: after(days) })
        .where(eq(kmsKeys.id, row.id))
        .returning();
      ctx.note({ days });
      ctx.emit("key.removing", { id: row.id, name: row.name, at: gone!.removeAt!.toISOString() });
      return { items: [uid(row)] };
    },
  },
  encrypt: {
    action: "keys.encrypt",
    async run(ctx, call) {
      const { payload } = call;
      const use = { mask: usages.encrypt, making: true, verb: "encrypt" };
      const { row, algorithm, material } = await ready<Cipher>(ctx, call, "encrypt", use);
      needGcm(call, row);
      // The same nonce twice would give the key away, so nobody but us chooses it.
      if (payload.has("ivCounterNonce")) throw invalid("The server chooses the nonce. Leave it out.");
      const data = payload.need(payload.bytes("data"), "data");
      const context = payload.bytes("authenticatedEncryptionAdditionalData") ?? Buffer.alloc(0);
      const sealed = algorithm.encrypt(material, data, context);
      const beside = hasTag(call.version);
      return {
        items: [
          uid(row),
          bytes("data", sealed.subarray(NONCE, beside ? -TAG : undefined)),
          bytes("ivCounterNonce", sealed.subarray(0, NONCE)),
          beside && bytes("authenticatedEncryptionTag", sealed.subarray(-TAG)),
        ],
      };
    },
  },
  decrypt: {
    action: "keys.decrypt",
    async run(ctx, call) {
      const { payload } = call;
      const use = { mask: usages.decrypt, making: false, verb: "decrypt" };
      const { row, algorithm, material } = await ready<Cipher>(ctx, call, "encrypt", use);
      needGcm(call, row);
      const data = payload.need(payload.bytes("data"), "data");
      const nonce = payload.need(payload.bytes("ivCounterNonce"), "ivCounterNonce");
      const tag = payload.bytes("authenticatedEncryptionTag") ?? Buffer.alloc(0);
      if (nonce.length !== NONCE || ![0, TAG].includes(tag.length))
        throw invalid("The nonce has 12 bytes and the tag 16.");
      const context = payload.bytes("authenticatedEncryptionAdditionalData") ?? Buffer.alloc(0);
      try {
        const text = algorithm.decrypt(material, Buffer.concat([nonce, data, tag]), context);
        return { items: [uid(row), bytes("data", text)] };
      } catch (error) {
        if (!(error instanceof CannotOpen)) throw error;
        throw new KmipError("cryptographicFailure", "This does not open with this key.");
      }
    },
  },
  mac: {
    action: "keys.mac",
    async run(ctx, call) {
      const use = { mask: usages.macGenerate, making: true, verb: "make codes" };
      const { row, algorithm, material } = await ready<Authenticator>(ctx, call, "mac", use);
      needHash(call, row);
      const data = call.payload.need(call.payload.bytes("data"), "data");
      return { items: [uid(row), bytes("macData", algorithm.mac(material, data))] };
    },
  },
  macVerify: {
    action: "keys.verifyMac",
    async run(ctx, call) {
      const use = { mask: usages.macVerify, making: false, verb: "check codes" };
      const { row, algorithm, material } = await ready<Authenticator>(ctx, call, "mac", use);
      needHash(call, row);
      const { payload } = call;
      const data = payload.need(payload.bytes("data"), "data");
      const valid = sameBytes(algorithm.mac(material, data), payload.need(payload.bytes("macData"), "macData"));
      ctx.note({ valid });
      return { items: [uid(row), enumeration("validityIndicator", valid ? 1 : 2)] };
    },
  },
};
/** What needs no key and no project. */
export const general: Partial<Record<Operation, (call: Pick<Call, "payload" | "version">) => (Item | false)[]>> = {
  query: ({ payload }) => {
    const asked = payload.all("queryFunction").map(({ value }) => value);
    return [
      ...(asked.includes(1) ? known.map((name) => enumeration("operation", operations[name])) : []),
      asked.includes(2) && enumeration("objectType", symmetricKey),
      asked.includes(3) && text("vendorIdentification", "Hirz"),
    ];
  },
  discoverVersions: ({ payload }) => {
    const asked = payload.all("protocolVersion").map((one) => {
      const fields = new Fields(one);
      return `${fields.integer("protocolVersionMajor")}.${fields.integer("protocolVersionMinor")}`;
    });
    return versions
      .filter(({ major, minor }) => !asked.length || asked.includes(`${major}.${minor}`))
      .map(writeVersion);
  },
};
const known = [...Object.keys(handlers), ...Object.keys(general)] as Operation[];
export const writeVersion = ({ major, minor }: Version) =>
  structure("protocolVersion", integer("protocolVersionMajor", major), integer("protocolVersionMinor", minor));

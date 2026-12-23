import { KmipError, type Tag, tags } from "./numbers";

/**
 * Tag, type, length, value: how KMIP writes everything. A value is filled up
 * to eight bytes, and a structure holds others.
 */
export const types = {
  structure: 1,
  integer: 2,
  longInteger: 3,
  bigInteger: 4,
  enumeration: 5,
  boolean: 6,
  text: 7,
  bytes: 8,
  date: 9,
  interval: 10,
  dateExtended: 11,
} as const;
type Value = Item[] | number | bigint | boolean | string | Buffer | Date;
export type Item = { tag: number; type: number; value: Value };

const item = (type: keyof typeof types) => (tag: Tag, value: Value) => ({ tag: tags[tag], type: types[type], value });
/** Leaves out what is not there, so a caller can write a whole answer in one go. */
export const structure = (tag: Tag, ...items: (Item | undefined | false)[]): Item => ({
  tag: tags[tag],
  type: types.structure,
  value: items.filter((one) => !!one),
});
export const integer = item("integer") as (tag: Tag, value: number) => Item;
export const enumeration = item("enumeration") as (tag: Tag, value: number) => Item;
export const boolean = item("boolean") as (tag: Tag, value: boolean) => Item;
export const text = item("text") as (tag: Tag, value: string) => Item;
export const bytes = item("bytes") as (tag: Tag, value: Buffer) => Item;
export const date = item("date") as (tag: Tag, value: Date) => Item;

const fixed: Record<number, number> = {
  [types.integer]: 4,
  [types.longInteger]: 8,
  [types.enumeration]: 4,
  [types.boolean]: 8,
  [types.date]: 8,
  [types.interval]: 4,
  [types.dateExtended]: 8,
};
const long = (value: bigint) => {
  const out = Buffer.alloc(8);
  out.writeBigInt64BE(value);
  return out;
};
const inside = ({ type, value }: Item): Buffer => {
  switch (type) {
    case types.structure:
      return Buffer.concat((value as Item[]).map(encode));
    case types.integer: {
      const out = Buffer.alloc(4);
      out.writeInt32BE(value as number);
      return out;
    }
    case types.enumeration:
    case types.interval: {
      const out = Buffer.alloc(4);
      out.writeUInt32BE(value as number);
      return out;
    }
    case types.boolean:
      return long(value ? 1n : 0n);
    case types.longInteger:
    case types.dateExtended:
      return long(value as bigint);
    case types.date:
      return long(BigInt(Math.floor((value as Date).getTime() / 1000)));
    case types.text:
      return Buffer.from(value as string);
    default:
      return value as Buffer;
  }
};
export function encode(it: Item): Buffer {
  const value = inside(it);
  const head = Buffer.alloc(8);
  head.writeUIntBE(it.tag, 0, 3);
  head[3] = it.type;
  head.writeUInt32BE(value.length, 4);
  return Buffer.concat([head, value, Buffer.alloc((8 - (value.length % 8)) % 8)]);
}

const broken = (what: string) => new KmipError("invalidMessage", `The message cannot be read: ${what}.`);
/** Reads one item and nothing after it. Everything about it is checked, because anybody can send it. */
export function decode(from: Buffer): Item {
  const [it, end] = read(from, 0, from.length, 0);
  if (end !== from.length) throw broken("there is more than one");
  return it;
}
function read(from: Buffer, at: number, end: number, depth: number): [Item, number] {
  if (depth > 24) throw broken("it is too deep");
  if (at + 8 > end) throw broken("it ends in the middle");
  const [tag, type, length] = [from.readUIntBE(at, 3), from[at + 3]!, from.readUInt32BE(at + 4)];
  const start = at + 8;
  const stop = start + length;
  const next = stop + ((8 - (length % 8)) % 8);
  if (next > end) throw broken("something is longer than the message");
  const wanted = fixed[type];
  if (wanted !== undefined && length !== wanted) throw broken("a number has another length");
  const part = from.subarray(start, stop);
  const value = (): Value => {
    switch (type) {
      case types.structure: {
        const items: Item[] = [];
        for (let i = start; i < stop; ) {
          const [one, after] = read(from, i, stop, depth + 1);
          items.push(one);
          i = after;
        }
        return items;
      }
      case types.integer:
        return part.readInt32BE();
      case types.enumeration:
      case types.interval:
        return part.readUInt32BE();
      case types.boolean:
        return part.readBigInt64BE() !== 0n;
      case types.longInteger:
      case types.dateExtended:
        return part.readBigInt64BE();
      case types.date: {
        const seconds = part.readBigInt64BE();
        const read = new Date(Number(seconds) * 1000);
        if (Number.isNaN(read.getTime())) throw broken("a date is outside of all time");
        return read;
      }
      case types.text:
        return part.toString("utf8");
      case types.bytes:
      case types.bigInteger:
        // A copy, so a key does not keep the whole message in memory.
        return Buffer.from(part);
      default:
        throw broken("there is a type that does not exist");
    }
  };
  return [{ tag, type, value: value() }, next];
}

/** What is inside a structure, by name. Asking for something of another type refuses the message. */
export class Fields {
  readonly items: Item[];
  constructor(readonly of: Item | undefined) {
    if (of && of.type !== types.structure) throw broken("a structure is missing");
    this.items = (of?.value as Item[] | undefined) ?? [];
  }
  has(tag: Tag) {
    return this.items.some((one) => one.tag === tags[tag]);
  }
  all(tag: Tag): Item[] {
    return this.items.filter((one) => one.tag === tags[tag]);
  }
  in(tag: Tag): Fields {
    return new Fields(this.all(tag)[0]);
  }
  #one<T>(tag: Tag, type: keyof typeof types): T | undefined {
    const [found] = this.all(tag);
    if (found && found.type !== types[type])
      throw new KmipError("invalidField", `The field ${tag} has another type than it should.`);
    return found?.value as T | undefined;
  }
  text = (tag: Tag) => this.#one<string>(tag, "text");
  integer = (tag: Tag) => this.#one<number>(tag, "integer");
  enumeration = (tag: Tag) => this.#one<number>(tag, "enumeration");
  bytes = (tag: Tag) => this.#one<Buffer>(tag, "bytes");
  boolean = (tag: Tag) => this.#one<boolean>(tag, "boolean");
  date = (tag: Tag) => this.#one<Date>(tag, "date");
  need<T>(value: T | undefined, tag: Tag): T {
    if (value === undefined) throw new KmipError("missingData", `The field ${tag} is missing.`);
    return value;
  }
}

/** Cuts messages out of a stream. A length is believed up to `most` only. */
export class Messages {
  #parts: Buffer[] = [];
  #size = 0;
  constructor(readonly most: number) {}
  *add(part: Buffer): Generator<Buffer> {
    this.#parts.push(part);
    this.#size += part.length;
    while (this.#size >= 8) {
      let all = this.#parts.length === 1 ? this.#parts[0]! : Buffer.concat(this.#parts);
      this.#parts = [all];
      if (all.readUIntBE(0, 3) !== tags.requestMessage && all.readUIntBE(0, 3) !== tags.responseMessage)
        throw broken("it does not begin like one");
      const length = 8 + all.readUInt32BE(4);
      if (length > this.most) throw broken("it is too long");
      if (this.#size < length) return;
      yield all.subarray(0, length);
      all = all.subarray(length);
      this.#parts = all.length ? [all] : [];
      this.#size = all.length;
    }
  }
}

import { BadRequest, readingFrom } from "./authority";
import { readCertificate } from "./read";

type Value = string | number | boolean | Date | Buffer | Value[] | { [key: string]: Value };
const words: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex, decimal, word) =>
    word ? (words[word] ?? whole) : String.fromCodePoint(Number.parseInt(hex ?? decimal, hex ? 16 : 10)),
  );

/** The property lists of Apple in XML. Only what they are made of, and nothing else of XML. */
export function readPropertyList(xml: string): Value {
  const tokens = xml.matchAll(
    /<(\/?)(plist|dict|array|key|string|date|data|integer|real|true|false)\b[^>]*?(\/?)>([^<]*)/g,
  );
  const next = () => tokens.next().value;
  const value = (token = next(), depth = 0): Value | undefined => {
    if (!token || depth > 30) throw new BadRequest("This property list is damaged.");
    const [, ends, tag, empty, text = ""] = token;
    if (ends) return;
    if (tag === "true" || tag === "false") return done(tag === "true", empty);
    if (tag === "dict") {
      const found: { [key: string]: Value } = Object.create(null);
      if (empty) return found;
      for (let key = value(next(), depth + 1); key !== undefined; key = value(next(), depth + 1)) {
        const one = value(next(), depth + 1);
        if (typeof key !== "string" || one === undefined) throw new BadRequest("This property list is damaged.");
        found[key] = one;
      }
      return found;
    }
    if (tag === "array") {
      const found: Value[] = [];
      if (empty) return found;
      for (let one = value(next(), depth + 1); one !== undefined; one = value(next(), depth + 1)) found.push(one);
      return found;
    }
    const given = plain(text);
    if (tag === "date") return done(new Date(given.trim()), empty);
    if (tag === "data") return done(Buffer.from(given, "base64"), empty);
    if (tag === "integer" || tag === "real") return done(Number(given), empty);
    return done(given, empty);
  };
  const done = <T>(one: T, empty: string | undefined) => {
    if (!empty) next();
    return one;
  };
  next();
  return value() ?? "";
}

export type Profile = {
  name: string;
  uuid: string;
  /** `com.example.shop`, or `com.example.*` for every app that begins so. */
  app: string;
  team: { id: string; name: string };
  kind: "app-store" | "ad-hoc" | "enterprise" | "development";
  /** How many devices may run it. None are named for the App Store. */
  devices: number;
  /** The numbers of these devices, as Apple writes them. */
  udids: string[];
  from: Date;
  until: Date;
  /** The fingerprints of the certificates that may sign with it. */
  certificates: string[];
};
/**
 * A provisioning profile of Apple. It is a signed message with a property list
 * in it. The signature is not checked: Xcode and the device do that, and a
 * wrong one opens nothing here.
 */
export function readProfile(bytes: Uint8Array): Profile {
  const wrong = "This is not a provisioning profile.";
  return readingFrom(() => {
    const file = Buffer.from(bytes);
    const [from, to] = [file.indexOf("<?xml"), file.indexOf("</plist>")];
    if (from < 0 || to < from) throw new BadRequest(wrong);
    const list = readPropertyList(file.subarray(from, to + 8).toString("utf8")) as Record<string, Value>;
    const text = (one: Value | undefined) => {
      if (typeof one !== "string" || !one) throw new BadRequest(wrong);
      return one;
    };
    const day = (one: Value | undefined) => {
      if (!(one instanceof Date) || Number.isNaN(one.getTime())) throw new BadRequest(wrong);
      return one;
    };
    const rights = (list.Entitlements ?? {}) as Record<string, Value>;
    const udids = ([list.ProvisionedDevices ?? []].flat() as Value[]).filter((one) => typeof one === "string");
    // On a Mac the same thing has a longer name.
    const whole = text(rights["application-identifier"] ?? rights["com.apple.application-identifier"]);
    return {
      name: text(list.Name),
      uuid: text(list.UUID),
      app: whole.slice(whole.indexOf(".") + 1),
      team: { id: text([list.TeamIdentifier].flat()[0]), name: typeof list.TeamName === "string" ? list.TeamName : "" },
      kind: list.ProvisionsAllDevices
        ? "enterprise"
        : !udids.length
          ? "app-store"
          : rights["get-task-allow"] === true
            ? "development"
            : "ad-hoc",
      devices: udids.length,
      udids,
      from: day(list.CreationDate),
      until: day(list.ExpirationDate),
      certificates: ([list.DeveloperCertificates ?? []].flat() as Value[]).flatMap((one) =>
        Buffer.isBuffer(one) ? [readCertificate(one).fingerprint] : [],
      ),
    };
  }, wrong);
}

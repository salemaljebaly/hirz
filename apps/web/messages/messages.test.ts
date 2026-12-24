import { expect, test } from "bun:test";
import {
  type AnyContract,
  certificateServices,
  connectionSettings,
  contract,
  decoyKinds,
  deliveryKinds,
  directorySettings,
  dynamicKinds,
  machineSettings,
  migrationKinds,
  rotationKinds,
  signInSettings,
  streamSettings,
  syncKinds,
  webhookSettings,
} from "@hirz/contracts";
import { organizationActions, projectActions } from "@hirz/permissions";
import { fieldsOf, wordsFor } from "../lib/settings-fields";
import ar from "./ar.json";
import en from "./en.json";

const mapValues = <T, R>(all: Record<string, T>, to: (one: T) => R) =>
  Object.fromEntries(Object.entries(all).map(([key, one]) => [key, to(one)]));
const flat = (value: object, before = ""): [string, string][] =>
  Object.entries(value).flatMap(([key, v]) =>
    typeof v === "string" ? [[before + key, v] as [string, string]] : flat(v, `${before}${key}.`),
  );
const [english, arabic] = [new Map(flat(en)), new Map(flat(ar))];

test("both languages have the same sentences with the same blanks", () => {
  expect([...arabic.keys()].sort()).toEqual([...english.keys()].sort());
  const blanks = (text: string) => [...new Set([...text.matchAll(/[{<]([a-z]\w*)[,}>]/g)].map((m) => m[1]))].sort();
  for (const [key, text] of english)
    expect({ key, blanks: blanks(arabic.get(key)!) }).toEqual({ key, blanks: blanks(text) });
});

test("no sentence is empty, and Arabic uses Western digits", () => {
  for (const [key, text] of [...english, ...arabic])
    expect({ key, ok: !!text.trim() && !/[٠-٩]/.test(text) }).toEqual({ key, ok: true });
});

/** Two words for one thing make a reader look for a difference that is not there. */
test("Arabic has one word for one thing", () => {
  const instead = {
    خادم: /سيرفر/,
    عنقود: /كلستر/,
    استعمال: /استخد|[يتن]ستخدم/,
    "رمز استرجاع": /استرداد/,
    "كلمة مرور": /كلمة (ال)?سر/,
    "أسرار مؤقتة": /ديناميكي/,
    "خطافات الويب": /ويب هوك/,
    "ًا": /اً/,
  };
  const found = [...arabic].flatMap(([key, text]) =>
    Object.entries(instead)
      .filter(([, other]) => other.test(text))
      .map(([word]) => `${key}: ${word}`),
  );
  expect(found).toEqual([]);
});

test("every right and every recorded event has words in both languages", () => {
  const key = (name: string) => name.replaceAll(".", "_");
  for (const action of [...Object.keys(organizationActions), ...Object.keys(projectActions)])
    expect(english.has(`actions.${key(action)}`) || action).toBe(true);
  const recorded = Object.entries(contract as AnyContract).flatMap(([group, routes]) =>
    Object.entries(routes)
      .filter(([, r]) => !r.quiet)
      .map(([name]) => `${group}.${name}`),
  );
  expect(recorded.filter((name) => !english.has(`events.${key(name)}`))).toEqual([]);
});

test("every field of every form that is made from a schema has a label in both languages", () => {
  const forms = {
    "": machineSettings,
    signIn_: signInSettings,
    directory_: directorySettings,
    stream_: streamSettings,
    connection_: connectionSettings,
    sync_: mapValues(syncKinds, ({ target }) => target),
    webhook_: webhookSettings,
    migration_: mapValues(migrationKinds, ({ source }) => source),
    rotation_: mapValues(rotationKinds, ({ settings }) => settings),
    dynamic_: mapValues(dynamicKinds, ({ settings }) => settings),
    authority_: mapValues(certificateServices, ({ settings }) => settings),
    delivery_: mapValues(deliveryKinds, ({ settings }) => settings),
    decoy_: mapValues(decoyKinds, ({ settings }) => settings),
  };
  const missing = Object.entries(forms).flatMap(([before, kinds]) =>
    Object.entries(kinds).flatMap(([kind, type]) =>
      fieldsOf(type)
        .filter(({ name }) => !wordsFor(`${before}${kind}`, name).some((key) => english.has(`fields.labels.${key}`)))
        .map(({ name }) => `${before}${kind}: ${name}`),
    ),
  );
  expect(missing).toEqual([]);
});

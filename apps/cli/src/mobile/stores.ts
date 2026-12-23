import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { androidNames, iosNames } from "@hirz/contracts";
import { parse } from "@hirz/formats";
import type { HeldFiles } from "../held-files";
import type { Loaded } from "../load";
import { usage } from "../output";

/** What uploads to the stores: the names under which fastlane and Apple's tools look for it. */
export function storesIn({ values, files }: Pick<Loaded, "values" | "files">, held: () => HeldFiles) {
  const env: Record<string, string> = {};
  const contentOf = (name: string) => (files[name] ? Buffer.from(values[name]!, "base64") : undefined);
  const play = contentOf(androidNames.play);
  if (play) env.SUPPLY_JSON_KEY = held().put("play", "play-service-account.json", play);
  const key = contentOf(iosNames.storeKey);
  const [id, issuer] = [values[iosNames.storeKeyId], values[iosNames.storeIssuer]];
  if (key && id && issuer) {
    const about = { key_id: id, issuer_id: issuer, key: key.toString("utf8"), in_house: false };
    const file = held().put("store-key", `AuthKey_${id.replace(/[^\w-]/g, "")}.p8`, key);
    Object.assign(env, {
      APP_STORE_CONNECT_API_KEY_KEY_ID: id,
      APP_STORE_CONNECT_API_KEY_ISSUER_ID: issuer,
      APP_STORE_CONNECT_API_KEY_KEY_FILEPATH: file,
      APP_STORE_CONNECT_API_KEY_PATH: held().put("store-key-json", "app-store-connect.json", JSON.stringify(about)),
      // `xcrun altool --apiKey` looks for the key in this folder.
      API_PRIVATE_KEYS_DIR: file.slice(0, file.lastIndexOf("/")),
    });
  }
  return env;
}

const inFastlane = "APP_STORE_CONNECT_API_KEY";
/** The `.env` of fastlane, where many apps have the key of App Store Connect. Everything else in it is left alone. */
export function readFastlaneEnv(path: string) {
  const values = Object.fromEntries(parse(readFileSync(path, "utf8"), "env").map(({ name, value }) => [name, value]));
  const of = (name: string) => values[`${inFastlane}_${name}`]?.trim() || undefined;
  const [id, issuer, file, written] = [of("KEY_ID"), of("ISSUER_ID"), of("KEY_FILEPATH"), of("KEY")];
  let key = written;
  if (!key && file) key = readFileSync(resolve(dirname(path), file), "utf8");
  if (!key || !id) throw usage(`There is no ${inFastlane}_KEY with its ${inFastlane}_KEY_ID in ${path}.`);
  if (!key.includes("-----BEGIN")) key = Buffer.from(key, "base64").toString("utf8");
  const pem = `${key.replaceAll("\\n", "\n").trim()}\n`;
  if (!pem.startsWith("-----BEGIN")) throw usage(`The key in ${path} is not one of App Store Connect.`);
  return { file: { name: `AuthKey_${id}.p8`, data: Buffer.from(pem).toString("base64") }, id, issuer };
}

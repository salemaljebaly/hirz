import { androidNames, iosNames } from "@hirz/contracts";
import type { HeldFiles } from "../held-files";
import type { Loaded } from "../load";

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

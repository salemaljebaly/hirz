import { z } from "zod";
import { base64, fileName, path, SecretFile } from "./projects";
import { get, id, main, name, post, put, secret, slug, when } from "./route";

/** What the build tools find in a folder. The command line and the dashboard use the same names. */
export const androidNames = {
  keystore: "ANDROID_KEYSTORE",
  password: "ANDROID_KEYSTORE_PASSWORD",
  alias: "ANDROID_KEY_ALIAS",
  keyPassword: "ANDROID_KEY_PASSWORD",
  play: "PLAY_SERVICE_ACCOUNT",
} as const;
export const iosNames = {
  certificate: "IOS_CERTIFICATE",
  password: "IOS_CERTIFICATE_PASSWORD",
  /** One for each app, widget and extension. The others begin with it too. */
  profile: "IOS_PROFILE",
  storeKey: "APP_STORE_CONNECT_KEY",
  storeKeyId: "APP_STORE_CONNECT_KEY_ID",
  storeIssuer: "APP_STORE_CONNECT_ISSUER_ID",
} as const;
export const isProfileName = (name: string) => name === iosNames.profile || name.startsWith(`${iosNames.profile}_`);

export const mobileProblems = [
  "not-allowed",
  "not-a-file",
  "unreadable",
  "needs-password",
  "wrong-password",
  "wrong-key-password",
  "needs-alias",
  "no-such-key",
  "no-key",
  "ended",
  "ends-soon",
  "other-certificate",
  "other-team",
  "needs-key-id",
  "needs-issuer",
] as const;
const Problem = z.object({
  code: z.enum(mobileProblems),
  secret: z.string().describe("The name of the secret it is about."),
});

const Key = z.object({
  alias: z.string().nullable(),
  owner: z.string().describe("Whose certificate it is."),
  team: z.string().nullable().describe("The team at Apple. Null for Android."),
  sha1: z.string(),
  sha256: z.string(),
  until: when,
});
const Profile = z.object({
  name: z.string(),
  uuid: z.string(),
  app: z.string().describe("The bundle id. `com.example.*` is every app that begins so."),
  kind: z.enum(["app-store", "ad-hoc", "enterprise", "development"]),
  team: z.object({ id: z.string(), name: z.string() }),
  devices: z.number(),
  until: when,
});
const Android = z.object({
  file: SecretFile.nullable(),
  key: Key.nullable().describe("The one that signs the app."),
  aliases: z.array(z.string()),
  play: z.object({ file: SecretFile, account: z.string().nullable() }).nullable(),
  problems: z.array(Problem),
});
const Ios = z.object({
  file: SecretFile.nullable(),
  certificate: Key.nullable(),
  profiles: z.array(z.object({ secret: z.string(), file: SecretFile, profile: Profile.nullable() })),
  store: z.object({ file: SecretFile, keyId: z.string().nullable() }).nullable(),
  problems: z.array(Problem),
});
const App = z.object({ path: z.string(), android: Android.nullable(), ios: Ios.nullable() });
export type MobileApp = z.output<typeof App>;

const file = z.object({
  name: fileName,
  data: secret(base64.min(4)).describe("What is in it, in base64."),
});
const password = secret(z.string().max(1000));
const place = {
  environment: slug.or(id),
  path,
  message: z.string().max(300).default(""),
};
const Saved = z.object({
  commit: id.nullable(),
  secrets: z.array(z.object({ name: z.string(), version: z.number() })),
  request: id.nullable().describe("Set when the change waits for approval."),
});
export const mobile = {
  show: get("/v1/projects/{project}/mobile", {
    summary: "The signing files of the mobile apps: what they sign, until when, and what is wrong",
    access: "secrets.list",
    agent: "read",
    quiet: true,
    query: { environment: slug.or(id) },
    response: z.object({ apps: z.array(App) }),
  }),
  check: post("/v1/projects/{project}/mobile/check", {
    summary: "Look into a signing file without keeping it",
    access: "secrets.write",
    agent: "never",
    quiet: true,
    body: z.object({ file, password: password.optional() }),
    response: z.object({
      kind: z.enum(["keystore", "certificate", "profile", "store-key", "play-account", "unknown"]),
      opened: z.boolean().describe("False when the password is missing or wrong."),
      keys: z.array(Key),
      profile: Profile.nullable(),
      account: z.string().nullable(),
      keyId: z.string().nullable().describe("The key id that is in the name of a key of App Store Connect."),
    }),
  }),
  android: put("/v1/projects/{project}/mobile/android", {
    summary: "Keep what signs an Android app. What is left out stays as it is",
    access: "secrets.write",
    agent: "never",
    sensitive: true,
    body: z.object({
      ...place,
      keystore: file.optional(),
      make: z
        .object({ owner: name })
        .optional()
        .describe("Make a new keystore for an app that is in no store yet, with a password nobody has to know."),
      password: password.optional(),
      alias: main(z.string().max(200).optional()).describe("May be left out when there is only one key."),
      keyPassword: password.optional().describe("Left out, it is the password of the keystore."),
      play: file.optional().describe("The JSON of a Google service account that may upload to Google Play."),
    }),
    response: Saved,
  }),
  ios: put("/v1/projects/{project}/mobile/ios", {
    summary: "Keep what signs an iOS app. What is left out stays as it is",
    access: "secrets.write",
    agent: "never",
    sensitive: true,
    body: z.object({
      ...place,
      certificate: file.optional().describe("A .p12 with the certificate and its private key."),
      password: password.optional(),
      profiles: z.array(file).max(20).default([]).describe("One for the app and one for each extension."),
      storeKey: file.optional().describe("The .p8 of App Store Connect."),
      storeKeyId: z.string().max(50).optional(),
      storeIssuer: z.string().max(100).optional(),
    }),
    response: Saved,
  }),
};

import { createPrivateKey, sign } from "node:crypto";
import { bearer, type Fetch, ProviderError, renewing, rest } from "./http";
import { pages } from "./sync";

/** What a profile is for. An app that a company gives only to its own people has another service at Apple. */
export type AppleKind = "app-store" | "ad-hoc" | "development";
export type AppleCertificate = {
  id: string;
  name: string;
  for: "distribution" | "development" | "other";
  until: string;
  /** DER in base64. */
  content: string;
};
/** Its content is a whole `.mobileprovision` in base64. */
export type AppleProfile = { id: string; name: string; uuid: string; valid: boolean; content: string };
export type AppleDevice = { id: string; name: string; udid: string; enabled: boolean };
export type AppleApp = { id: string; app: string; name: string };

type Row = { id: string; attributes: Record<string, string | null> };
type Page = { data: Row[]; links?: { next?: string | null } };

const title = "App Store Connect";
const profileTypes = {
  "app-store": "IOS_APP_STORE",
  "ad-hoc": "IOS_APP_ADHOC",
  development: "IOS_APP_DEVELOPMENT",
} as const;
const certificateTypes: Record<string, "distribution" | "development"> = {
  DISTRIBUTION: "distribution",
  IOS_DISTRIBUTION: "distribution",
  DEVELOPMENT: "development",
  IOS_DEVELOPMENT: "development",
};
const minutes = 10;
const text = (one: string | null | undefined) => one ?? "";
const certificateOf = ({ id, attributes }: Row): AppleCertificate => ({
  id,
  name: text(attributes.name ?? attributes.displayName),
  for: certificateTypes[text(attributes.certificateType)] ?? "other",
  until: text(attributes.expirationDate),
  content: text(attributes.certificateContent),
});
const profileOf = ({ id, attributes }: Row): AppleProfile => ({
  id,
  name: text(attributes.name),
  uuid: text(attributes.uuid),
  valid: attributes.profileState === "ACTIVE",
  content: text(attributes.profileContent),
});
const deviceOf = ({ id, attributes }: Row): AppleDevice => ({
  id,
  name: text(attributes.name),
  udid: text(attributes.udid),
  enabled: attributes.status === "ENABLED",
});
const link = (type: string, id: string) => ({ type, id });

/**
 * Certificates, profiles and devices of a team at Apple. Nothing here takes
 * anything away there: what somebody else made stays.
 */
export function appStoreConnect(
  { keyId, issuer, key }: { keyId: string; issuer: string; key: string },
  send: Fetch,
  base = "https://api.appstoreconnect.apple.com",
) {
  const token = renewing(async () => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    // A little earlier, because a clock that is ahead of Apple's is refused.
    const claims = { iss: issuer, iat: now - 60, exp: now + minutes * 60, aud: "appstoreconnect-v1" };
    const said = `${part({ alg: "ES256", kid: keyId, typ: "JWT" })}.${part(claims)}`;
    let signature: Buffer;
    try {
      signature = sign("sha256", Buffer.from(said), { key: createPrivateKey(key), dsaEncoding: "ieee-p1363" });
    } catch {
      throw new ProviderError(title, 401, "bad_key", `The key of ${title} cannot be read.`);
    }
    return { token: `${said}.${signature.toString("base64url")}`, until: (now + minutes * 60) * 1000 };
  });
  const call = rest(title, base, async () => bearer((await token()).token), send);
  const all = (path: string) =>
    pages<Row, string>(async (next) => {
      const { data, links } = await call<Page>("GET", next ?? path);
      return { items: data, next: links?.next };
    });
  const make = async (type: string, attributes: object, relationships?: object) =>
    (await call<{ data: Row }>("POST", `/v1/${type}`, { data: { type, attributes, relationships } })).data;
  return {
    certificates: async () => (await all("/v1/certificates?limit=200")).map(certificateOf),
    profiles: async (kind: AppleKind) =>
      (await all(`/v1/profiles?limit=200&filter[profileType]=${profileTypes[kind]}`)).map(profileOf),
    /** Those that can run an app for iOS. */
    devices: async () =>
      (await all("/v1/devices?limit=200"))
        .filter(({ attributes }) => !["APPLE_TV", "MAC"].includes(text(attributes.deviceClass)))
        .map(deviceOf),
    apps: async (): Promise<AppleApp[]> =>
      (await all("/v1/bundleIds?limit=200"))
        .filter(({ attributes }) => attributes.platform !== "MAC_OS")
        .map(({ id, attributes }) => ({ id, app: text(attributes.identifier), name: text(attributes.name) })),

    makeCertificate: async (kind: AppleKind, request: string) => {
      const certificateType = kind === "development" ? "DEVELOPMENT" : "DISTRIBUTION";
      return certificateOf(await make("certificates", { csrContent: request, certificateType }));
    },
    makeProfile: async (
      kind: AppleKind,
      { name, app, certificate, devices }: { name: string; app: string; certificate: string; devices: string[] },
    ) =>
      profileOf(
        await make(
          "profiles",
          { name, profileType: profileTypes[kind] },
          {
            bundleId: { data: link("bundleIds", app) },
            certificates: { data: [link("certificates", certificate)] },
            ...(kind !== "app-store" && { devices: { data: devices.map((id) => link("devices", id)) } }),
          },
        ),
      ),
    register: async ({ name, udid }: { name: string; udid: string }) =>
      deviceOf(await make("devices", { name, udid, platform: "IOS" })),
  };
}
export type AppStoreConnect = ReturnType<typeof appStoreConnect>;

import type { SignInSettings } from "@hirz/contracts";
import { type CacheProvider, type Profile, SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { WrongProof, wrong } from "../../core/proofs";
import type { Arrival } from "./people";

type Settings = SignInSettings<"saml">;
export type SamlPlace = { callback: string; entity: string };
/** Which requests of ours still wait for an answer. Asking for one takes it away. */
const nothing: CacheProvider = {
  saveAsync: async () => null,
  getAsync: async () => null,
  removeAsync: async () => null,
};

const make = (settings: Settings, { callback, entity }: SamlPlace, requests: CacheProvider = nothing) =>
  new SAML({
    callbackUrl: callback,
    issuer: entity,
    audience: entity,
    entryPoint: settings.signInUrl,
    idpIssuer: settings.entityId,
    idpCert: settings.certificates,
    wantAssertionsSigned: true,
    // The signature of the assertion is what counts. One around everything is checked too when it is there.
    wantAuthnResponseSigned: false,
    disableRequestedAuthnContext: true,
    acceptedClockSkewMs: 30_000,
    maxAssertionAgeMs: 10 * 60_000,
    validateInResponseTo: settings.fromProvider ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always,
    cacheProvider: requests,
    signatureAlgorithm: "sha256",
    identifierFormat: null,
  });

export async function startSaml(settings: Settings, place: SamlPlace, state: string) {
  let id = "";
  const url = await make(settings, place, {
    ...nothing,
    saveAsync: async (key, value) => {
      id = key;
      return { value, createdAt: Date.now() };
    },
  }).getAuthorizeUrlAsync(state, undefined, {});
  return { url, details: { id } };
}

/** Reads the answer of the provider. `requestId` is what we asked, or nothing when nobody asked. */
export async function finishSaml(
  settings: Settings,
  place: SamlPlace,
  response: string,
  requestId: string | undefined,
) {
  const xml = Buffer.from(response, "base64").toString("utf8");
  // SAML forbids it, and it is only ever there for an attack.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) wrong("The answer holds a document type.");
  if (!settings.fromProvider && !requestId) wrong("Nobody here asked for this answer.");
  let profile: Profile | null;
  try {
    ({ profile } = await make(settings, place, {
      ...nothing,
      getAsync: async (key) => (key === requestId ? new Date().toISOString() : null),
    }).validatePostResponseAsync({ SAMLResponse: response }));
  } catch (error) {
    if (error instanceof WrongProof) throw error;
    return wrong(error instanceof Error ? error.message.slice(0, 200) : "The answer is not valid.");
  }
  if (!profile) return wrong("The answer names nobody.");
  const assertion = profile.getAssertion?.() as { Assertion?: { $?: { ID?: string } } } | undefined;
  const list = (name: string) => {
    const value = (profile as Record<string, unknown>)[name];
    return (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);
  };
  const arrival: Arrival = {
    subject: profile.nameID,
    email: list(settings.emailAttribute)[0] ?? list(emailName)[0] ?? profile.nameID,
    name: list(settings.nameAttribute)[0] ?? "",
    groups: list(settings.groupsAttribute),
  };
  return { arrival, assertion: assertion?.Assertion?.$?.ID ?? wrong("The assertion has no id.") };
}
const emailName = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress";

export const samlMetadata = (settings: Settings, place: SamlPlace) =>
  make(settings, place).generateServiceProviderMetadata(null, null);

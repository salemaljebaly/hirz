import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { ask, type Environment, type Fetch, renewing, soon } from "./http";

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };
type Token = { access_token: string; expires_in: number };
export type Bearer = () => Promise<{ token: string; until: number }>;
const read = async (response: Response) => {
  const { access_token, expires_in } = (await response.json()) as Token;
  return { token: access_token, until: Date.now() + expires_in * 1000 };
};

/** A token for Google Cloud from the key file of a service account. */
export function gcpFromKey(account: ServiceAccount, send: Fetch = fetch): Bearer {
  return renewing(() => {
    const now = Math.floor(Date.now() / 1000);
    const audience = account.token_uri ?? "https://oauth2.googleapis.com/token";
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: audience,
      iat: now,
      exp: now + 3600,
    };
    const text = `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}`;
    const signature = createSign("RSA-SHA256").update(text).sign(account.private_key, "base64url");
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${text}.${signature}`,
    });
    return ask("Google Cloud", () => send(audience, { method: "POST", body, signal: soon() }), read);
  });
}
/** The key file when one is named, or else the identity of the machine. */
export function gcpHere(env: Environment, send: Fetch = fetch): Bearer {
  if (env.GOOGLE_APPLICATION_CREDENTIALS)
    return gcpFromKey(JSON.parse(readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, "utf8")), send);
  const url = `http://${env.GCE_METADATA_HOST ?? "metadata.google.internal"}/computeMetadata/v1/instance/service-accounts/default/token`;
  return renewing(() =>
    ask("Google Cloud", () => send(url, { headers: { "metadata-flavor": "Google" }, signal: soon(3) }), read),
  );
}

/** JSON calls to a Google Cloud service. */
export const gcp =
  (bearer: Bearer, base: string, send: Fetch = fetch) =>
  async <T>(method: string, path: string, body?: object): Promise<T> => {
    const { token } = await bearer();
    return ask("Google Cloud", () =>
      send(base + path, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
        signal: soon(),
      }),
    );
  };

import { createHash, randomBytes } from "node:crypto";
import type { SignInSettings } from "@hirz/contracts";
import { ask, type Fetch, soon } from "@hirz/providers";
import { checkToken, discover, keysAt, wrong } from "../../core/proofs";
import type { Arrival } from "./people";

type Settings = SignInSettings<"oidc">;
const random = () => randomBytes(32).toString("base64url");
const tls = (ca: string | undefined) => (ca ? { tls: { ca } } : {});

export async function startOidc(settings: Settings, send: Fetch, callback: string, state: string) {
  const { authorization_endpoint } = await discover(settings.issuer, send, settings.ca);
  const [nonce, verifier] = [random(), random()];
  const url = new URL(authorization_endpoint);
  const more = {
    client_id: settings.clientId,
    redirect_uri: callback,
    response_type: "code",
    scope: settings.scopes,
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  };
  for (const [name, value] of Object.entries(more)) url.searchParams.set(name, value);
  return { url: url.href, details: { nonce, verifier } };
}

export async function finishOidc(
  settings: Settings,
  send: Fetch,
  callback: string,
  details: Record<string, string>,
  answer: URLSearchParams,
): Promise<Arrival> {
  const { issuer, clientId, clientSecret, ca } = settings;
  if (answer.get("error")) wrong(`The provider said ${answer.get("error")!.slice(0, 100)}.`);
  const found = await discover(issuer, send, ca);
  // RFC 9207: a provider that names itself must be the one that was asked.
  if (answer.has("iss") && answer.get("iss") !== issuer) wrong("Another issuer answered.");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: answer.get("code") ?? "",
    redirect_uri: callback,
    code_verifier: details.verifier!,
  });
  const headers: Record<string, string> = { accept: "application/json" };
  const ways = found.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  if (ways.includes("client_secret_basic"))
    headers.authorization = `Basic ${Buffer.from([clientId, clientSecret].map(encodeURIComponent).join(":")).toString("base64")}`;
  else {
    body.set("client_id", clientId);
    body.set("client_secret", clientSecret);
  }
  const tokens = await ask<{ id_token?: string; access_token?: string }>("The provider", () =>
    send(found.token_endpoint, { method: "POST", body, headers, signal: soon(), ...tls(ca) } as RequestInit),
  );
  if (!tokens.id_token) return wrong("The provider sent no identity token.");
  const { claims } = await checkToken(tokens.id_token, keysAt(found.jwks_uri, send, ca), {
    issuer,
    audiences: [clientId],
    nonce: details.nonce!,
  });
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId)
    wrong("The token is for others too.");
  let all: Record<string, unknown> = claims;
  if (!claims.email && tokens.access_token && found.userinfo_endpoint) {
    const more = await ask<Record<string, unknown>>("The provider", () =>
      send(found.userinfo_endpoint!, {
        headers: { authorization: `Bearer ${tokens.access_token}` },
        signal: soon(),
        ...tls(ca),
      } as RequestInit),
    );
    if (more.sub !== claims.sub) wrong("The provider spoke about two people.");
    all = { ...more, ...claims };
  }
  if (all.email_verified === false || all.email_verified === "false") wrong("The provider did not verify this email.");
  const groups = all[settings.groupsClaim];
  return {
    subject: String(claims.sub ?? ""),
    email: String(all.email ?? ""),
    name: String(all.name ?? all.preferred_username ?? ""),
    groups: Array.isArray(groups) ? groups.map(String) : [],
  };
}

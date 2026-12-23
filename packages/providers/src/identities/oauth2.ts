import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { basic, type Fetch, rest, trusting } from "../http";

export function oauthConnection(settings: ConnectionSettings<"oauth2">, send: Fetch) {
  const { clientId, clientSecret, sends, tokenUrl, revocationUrl } = settings;
  // RFC 6749 2.3.1: both are written the way forms are before they are joined.
  const form = (text: string) => new URLSearchParams({ x: text }).toString().slice(2);
  const headers = sends === "header" ? basic(form(clientId), form(clientSecret)) : {};
  const own: Record<string, string> = sends === "body" ? { client_id: clientId, client_secret: clientSecret } : {};
  const post = (url: string, fields: Record<string, string>) =>
    rest(
      "The sign-in server",
      url,
      headers,
      trusting(send, settings.ca),
    )("POST", "", new URLSearchParams({ ...own, ...fields }));
  type Answer = { access_token: string; expires_in?: number };
  return {
    token: (fields: Record<string, string>): Promise<Answer> =>
      post(tokenUrl, { grant_type: "client_credentials", ...fields }),
    end: revocationUrl && ((token: string) => post(revocationUrl, { token, token_type_hint: "access_token" })),
    async check() {
      await this.token({});
      return clientId;
    },
  };
}
type OAuth = ReturnType<typeof oauthConnection>;

export const oauthDynamic = issuing<OAuth, "oauth2">("oauth2", {
  issuer: ({ token, end }, { scopes, audience, resource }) => ({
    async issue({ until }) {
      const { access_token, expires_in } = await token({
        ...(scopes.length && { scope: scopes.join(" ") }),
        ...(audience && { audience }),
        ...(resource && { resource }),
      });
      return {
        fields: { accessToken: access_token },
        handle: { token: access_token },
        until: expires_in ? new Date(Date.now() + expires_in * 1000) : until,
      };
    },
    async remove({ handle }) {
      if (!handle || !end) return false;
      await end(String(handle.token));
    },
  }),
});

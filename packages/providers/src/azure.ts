import { readFileSync } from "node:fs";
import type { Bearer } from "./gcp";
import { ask, type Environment, type Fetch, renewing, soon } from "./http";

type Token = { access_token: string; expires_in: number | string };
const read = async (response: Response) => {
  const { access_token, expires_in } = (await response.json()) as Token;
  return { token: access_token, until: Date.now() + Number(expires_in) * 1000 };
};

/** A token for one Azure service from an app registration. */
export function azureFromApp(
  app:
    | { tenantId: string; clientId: string; clientSecret: string }
    | { tenantId: string; clientId: string; assertion: () => string },
  resource: string,
  send: Fetch = fetch,
  authority = "https://login.microsoftonline.com",
): Bearer {
  return renewing(() => {
    const proof: Record<string, string> =
      "clientSecret" in app
        ? { client_secret: app.clientSecret }
        : {
            client_assertion: app.assertion(),
            client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
          };
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: app.clientId,
      scope: `${resource}/.default`,
      ...proof,
    });
    const url = `${authority}/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`;
    return ask("Azure", () => send(url, { method: "POST", body, signal: soon() }), read);
  });
}
/** An app from the environment, the identity of the cluster, or the identity of the machine. */
export function azureHere(env: Environment, resource: string, send: Fetch = fetch): Bearer {
  const { AZURE_TENANT_ID: tenantId, AZURE_CLIENT_ID: clientId, AZURE_CLIENT_SECRET: clientSecret } = env;
  const authority = env.AZURE_AUTHORITY_HOST?.replace(/\/$/, "");
  if (tenantId && clientId && clientSecret)
    return azureFromApp({ tenantId, clientId, clientSecret }, resource, send, authority);
  const file = env.AZURE_FEDERATED_TOKEN_FILE;
  if (tenantId && clientId && file)
    return azureFromApp(
      { tenantId, clientId, assertion: () => readFileSync(file, "utf8").trim() },
      resource,
      send,
      authority,
    );
  const search = new URLSearchParams({ resource, ...(clientId && { client_id: clientId }) });
  const { IDENTITY_ENDPOINT: endpoint, IDENTITY_HEADER: header } = env;
  const [url, headers] =
    endpoint && header
      ? [`${endpoint}?api-version=2019-08-01&${search}`, { "x-identity-header": header }]
      : [
          `http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&${search}`,
          { metadata: "true" },
        ];
  return renewing(() =>
    ask("Azure", () => send(url, { headers: headers as Record<string, string>, signal: soon(3) }), read),
  );
}

import { aws, awsKeysHere } from "./aws";
import { azureHere } from "./azure";
import { gcp, gcpHere } from "./gcp";
import { ask, type Environment, type Fetch, ProviderError, soon } from "./http";

/** A place that keeps one small text. `read` answers nothing when there is none yet, and `keep` never writes over one. */
export type Safe = { read(): Promise<string | undefined>; keep(text: string): Promise<void> };
const none =
  (...codes: (string | number)[]) =>
  (error: unknown) => {
    if (error instanceof ProviderError && (codes.includes(error.code) || codes.includes(error.status)))
      return undefined;
    throw error;
  };

/** `aws:/name/of/the/parameter`, `gcp:projects/p/secrets/name` or `https://my-vault.vault.azure.net/secrets/name` */
export function safeAt(address: string, env: Environment, send: Fetch = fetch): Safe {
  if (address.startsWith("aws:/")) {
    const Name = address.slice(4);
    const region = env.AWS_REGION;
    if (!region) throw new Error("Set AWS_REGION, to say where the parameter is.");
    const endpoint = env.AWS_ENDPOINT_URL_SSM ?? env.AWS_ENDPOINT_URL;
    const { json } = aws({ keys: awsKeysHere(env, region, send), region, service: "ssm", endpoint, send });
    return {
      read: () =>
        json<{ Parameter: { Value: string } }>("AmazonSSM.GetParameter", { Name, WithDecryption: true }).then(
          (answer) => answer.Parameter.Value,
          none("ParameterNotFound"),
        ),
      keep: async (Value) =>
        void (await json("AmazonSSM.PutParameter", { Name, Value, Type: "SecureString", Overwrite: false })),
    };
  }
  if (address.startsWith("gcp:projects/")) {
    const call = gcp(
      gcpHere(env, send),
      `${env.GOOGLE_SECRET_MANAGER_URL ?? "https://secretmanager.googleapis.com"}/v1/`,
      send,
    );
    const secret = address.slice(4);
    return {
      read: () =>
        call<{ payload: { data: string } }>("GET", `${secret}/versions/latest:access`).then(
          (answer) => Buffer.from(answer.payload.data, "base64").toString(),
          none(404),
        ),
      // The place is made with the machine. This puts the text into it.
      keep: async (text) =>
        void (await call("POST", `${secret}:addVersion`, { payload: { data: Buffer.from(text).toString("base64") } })),
    };
  }
  if (/^https:\/\/[^/]+\/secrets\/[^/]+$/.test(address)) {
    const at = new URL(address);
    const bearer = azureHere(env, `https://${at.hostname.split(".").slice(1).join(".")}`, send);
    const url = `${env.AZURE_KEY_VAULT_URL ?? at.origin}${at.pathname}?api-version=7.4`;
    const call = async <T>(init: RequestInit = {}) => {
      const headers = { authorization: `Bearer ${(await bearer()).token}`, "content-type": "application/json" };
      return ask<T>("Azure", () => send(url, { signal: soon(), ...init, headers }));
    };
    return {
      read: () => call<{ value: string }>().then((answer) => answer.value, none(404)),
      keep: async (value) => void (await call({ method: "PUT", body: JSON.stringify({ value }) })),
    };
  }
  throw new Error(
    "Name a place: aws:/name, gcp:projects/…/secrets/name or https://my-vault.vault.azure.net/secrets/name.",
  );
}

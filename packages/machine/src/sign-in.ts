import { readFileSync } from "node:fs";
import { type BodyInput, client, contract } from "@hirz/contracts";
import { ask, aws, awsKeysHere, type Environment, soon } from "@hirz/providers";

/** The ways a program can prove who it is without anybody storing a password for it. */
export const signInWays = [
  "universal",
  "kubernetes",
  "aws",
  "gcp",
  "azure",
  "oidc",
  "jwt",
  "spiffe",
  "tls",
  "ldap",
] as const;
export type SignInWay = (typeof signInWays)[number];
export type SignIn = {
  way: SignInWay;
  /** The id of the machine identity. For `universal` it is the client id. */
  machine: string;
  secret?: string | undefined;
  /** Where the token of the platform is, when it is not at its usual place. */
  tokenFile?: string | undefined;
  /** Makes that token, for whoever signs in for somebody else. */
  makeToken?: (() => Promise<string>) | undefined;
  /** Whom the token of the platform is for. The address of the server when not given. */
  audience?: string | undefined;
  user?: string | undefined;
};
type Body = BodyInput<typeof contract.machines.signIn>;
type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount/token";
const text = (response: Response) => response.text();

/** GitHub makes a token for each job, for whoever it is asked for. */
async function platformToken(options: SignIn, server: string, env: Environment, send: Fetch) {
  const { tokenFile, audience } = options;
  const file = tokenFile ?? env.HIRZ_TOKEN_FILE;
  if (file) return readFileSync(file, "utf8").trim();
  const here = env.HIRZ_ID_TOKEN ?? env.BITBUCKET_STEP_OIDC_TOKEN;
  if (here) return here;
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer } = env;
  if (url && bearer) {
    const at = new URL(url);
    at.searchParams.set("audience", audience ?? server);
    const headers = { authorization: `Bearer ${bearer}` };
    const { value } = await ask<{ value: string }>("GitHub", () => send(at, { headers, signal: soon() }));
    return value;
  }
  throw new Error("There is no token of the platform here. Set HIRZ_TOKEN_FILE or HIRZ_ID_TOKEN.");
}

async function proof(options: SignIn, server: string, env: Environment, send: Fetch): Promise<Body> {
  const { way, machine, secret = "", audience, user = "" } = options;
  if (options.makeToken) return { method: way, machine, token: await options.makeToken() } as Body;
  switch (way) {
    case "universal":
      return { method: way, clientId: machine, clientSecret: secret };
    case "ldap":
      return { method: way, machine, user, password: secret };
    case "kubernetes": {
      const file = options.tokenFile ?? env.HIRZ_TOKEN_FILE ?? serviceAccount;
      return { method: way, machine, token: readFileSync(file, "utf8").trim() };
    }
    case "aws": {
      const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? "us-east-1";
      const seen: { headers: Record<string, string>; body: string }[] = [];
      const body = "Action=GetCallerIdentity&Version=2011-06-15";
      // The request is signed here and sent by the server, so the keys never leave this machine.
      const catching: Fetch = async (input) => {
        const request = input as Request;
        seen.push({ headers: Object.fromEntries(request.headers), body });
        return new Response();
      };
      const to = { keys: awsKeysHere(env, region, send), region, service: "sts", send: catching };
      await aws(to).signed("/", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/x-www-form-urlencoded; charset=utf-8",
          "x-hirz-audience": audience ?? server,
        },
      });
      return { method: way, machine, request: seen[0]! };
    }
    case "gcp": {
      const host = env.GCE_METADATA_HOST ?? "metadata.google.internal";
      const search = new URLSearchParams({ audience: audience ?? server, format: "full" });
      const url = `http://${host}/computeMetadata/v1/instance/service-accounts/default/identity?${search}`;
      const headers = { "metadata-flavor": "Google" };
      return {
        method: way,
        machine,
        token: await ask("Google Cloud", () => send(url, { headers, signal: soon(5) }), text),
      };
    }
    case "azure": {
      const resource = audience ?? "https://management.azure.com/";
      const search = new URLSearchParams({ "api-version": "2018-02-01", resource });
      if (env.AZURE_CLIENT_ID) search.set("client_id", env.AZURE_CLIENT_ID);
      const host = env.AZURE_POD_IDENTITY_AUTHORITY_HOST ?? "http://169.254.169.254";
      const url = `${host}/metadata/identity/oauth2/token?${search}`;
      const answer = await ask<{ access_token: string }>("Azure", () =>
        send(url, { headers: { metadata: "true" }, signal: soon(5) }),
      );
      return { method: way, machine, token: answer.access_token };
    }
    default:
      return { method: way, machine, token: await platformToken(options, server, env, send) };
  }
}

/** What the environment says about signing in, or nothing when it says nothing. */
export function signInFrom(env: Environment): SignIn | undefined {
  const way = env.HIRZ_SIGN_IN ?? (env.HIRZ_CLIENT_ID ? "universal" : undefined);
  if (!way) return;
  if (!signInWays.includes(way as SignInWay)) throw new Error(`HIRZ_SIGN_IN is one of: ${signInWays.join(", ")}.`);
  const machine = env.HIRZ_MACHINE ?? env.HIRZ_CLIENT_ID;
  if (!machine) throw new Error("HIRZ_MACHINE has to be the id of the machine identity.");
  return {
    way: way as SignInWay,
    machine,
    secret: env.HIRZ_CLIENT_SECRET ?? env.HIRZ_PASSWORD,
    audience: env.HIRZ_AUDIENCE,
    user: env.HIRZ_USER,
  };
}

/** Gives a token that works, and signs in again shortly before the last one ends. Many callers cause one sign-in. */
export function machineToken(
  options: SignIn,
  server: string,
  env: Environment = {},
  send: Fetch = fetch,
): (fresh?: boolean) => Promise<string> {
  let held: { token: string; until: number } | undefined;
  let signing: Promise<string> | undefined;
  const call = client({ url: server, agent: "hirz-machine", fetch: send as typeof fetch });
  return (fresh = false) => {
    if (held && !fresh && Date.now() < held.until) return Promise.resolve(held.token);
    signing ??= (async () => {
      const body = await proof(options, server, env, send);
      const { token, expiresAt } = await call(contract.machines.signIn, { body } as never);
      const left = Date.parse(expiresAt) - Date.now();
      held = { token, until: Date.now() + left * 0.8 };
      return token;
    })().finally(() => {
      signing = undefined;
    });
    return signing;
  };
}

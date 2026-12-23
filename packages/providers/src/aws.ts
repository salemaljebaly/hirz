import { readFileSync } from "node:fs";
import { AwsClient } from "aws4fetch";
import { ask, type Environment, type Fetch, ProviderError, renewing, soon } from "./http";

export type AwsKeys = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; until: number };
const forever = Number.POSITIVE_INFINITY;
const tag = (text: string, name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(text)?.[1];
const keysOfXml = (text: string): AwsKeys => {
  const [accessKeyId, secretAccessKey, sessionToken, ends] = [
    "AccessKeyId",
    "SecretAccessKey",
    "SessionToken",
    "Expiration",
  ].map((name) => tag(text, name));
  if (!accessKeyId || !secretAccessKey || !sessionToken || !ends)
    throw new ProviderError("AWS", 0, "unexpected_answer", "AWS answered with something else than keys.");
  return { accessKeyId, secretAccessKey, sessionToken, until: Date.parse(ends) };
};

/** The usual places, in the usual order: the environment, a token of the cluster, the container, the machine. */
export function awsKeysHere(env: Environment, region: string, send: Fetch = fetch): () => Promise<AwsKeys> {
  return renewing(async () => {
    const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN } = env;
    if (accessKeyId && secretAccessKey)
      return {
        accessKeyId,
        secretAccessKey,
        ...(AWS_SESSION_TOKEN && { sessionToken: AWS_SESSION_TOKEN }),
        until: forever,
      };
    if (env.AWS_WEB_IDENTITY_TOKEN_FILE && env.AWS_ROLE_ARN) {
      const search = new URLSearchParams({
        Action: "AssumeRoleWithWebIdentity",
        Version: "2011-06-15",
        RoleArn: env.AWS_ROLE_ARN,
        RoleSessionName: env.AWS_ROLE_SESSION_NAME ?? "hirz",
        WebIdentityToken: readFileSync(env.AWS_WEB_IDENTITY_TOKEN_FILE, "utf8").trim(),
      });
      const url = env.AWS_ENDPOINT_URL_STS ?? `https://sts.${region}.amazonaws.com/`;
      return ask(
        "AWS",
        () => send(url, { method: "POST", body: search, signal: soon() }),
        async (r) => keysOfXml(await r.text()),
      );
    }
    type Answer = { AccessKeyId: string; SecretAccessKey: string; Token: string; Expiration: string };
    const read = async (response: Response): Promise<AwsKeys> => {
      const { AccessKeyId, SecretAccessKey, Token, Expiration } = (await response.json()) as Answer;
      return {
        accessKeyId: AccessKeyId,
        secretAccessKey: SecretAccessKey,
        sessionToken: Token,
        until: Date.parse(Expiration),
      };
    };
    const { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: near, AWS_CONTAINER_CREDENTIALS_FULL_URI: full } = env;
    if (near || full) {
      const authorization = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE
        ? readFileSync(env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE, "utf8").trim()
        : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
      const headers: Record<string, string> = authorization ? { authorization } : {};
      return ask("AWS", () => send(full ?? `http://169.254.170.2${near}`, { headers, signal: soon(3) }), read);
    }
    const machine = env.AWS_EC2_METADATA_SERVICE_ENDPOINT ?? "http://169.254.169.254";
    const text = (response: Response) => response.text();
    const token = await ask(
      "AWS",
      () =>
        send(`${machine}/latest/api/token`, {
          method: "PUT",
          headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" },
          signal: soon(3),
        }),
      text,
    );
    const headers = { "x-aws-ec2-metadata-token": token };
    const path = `${machine}/latest/meta-data/iam/security-credentials/`;
    const role = (await ask("AWS", () => send(path, { headers, signal: soon(3) }), text)).split("\n")[0]!.trim();
    return ask("AWS", () => send(path + role, { headers, signal: soon(3) }), read);
  });
}

export type Aws = ReturnType<typeof aws>;
/** Signed calls to one AWS service in one region. */
export function aws(options: {
  keys: () => Promise<Omit<AwsKeys, "until">>;
  region: string;
  service: string;
  endpoint?: string | undefined;
  send?: Fetch;
}) {
  const { region, service, send = fetch } = options;
  // Users and roles are the same in every region, so their service has one address.
  const everywhere = ["iam", "route53"].includes(service) && !/^(cn|us-gov)-/.test(region);
  const host = everywhere ? service : `${service === "memorydb" ? "memory-db" : service}.${region}`;
  const base = options.endpoint ?? `https://${host}.amazonaws.com`;
  const signed = async (path: string, init: RequestInit) => {
    const signer = new AwsClient({
      ...(await options.keys()),
      // An address for every region is signed as if it were in the first one.
      ...{ region: everywhere ? "us-east-1" : region, service, retries: 0 },
    });
    return send(await signer.sign(base + path, init), { signal: soon() });
  };
  return {
    signed,
    /** Services that take JSON and name the action in a header: KMS, Secrets Manager, Parameter Store, ECS. */
    json: <T>(target: string, body: object, version = "1.1") =>
      ask<T>("AWS", () =>
        signed("/", {
          method: "POST",
          headers: { "content-type": `application/x-amz-json-${version}`, "x-amz-target": target },
          body: JSON.stringify(body),
        }),
      ),
    /** Services that have a path for everything and speak XML: Route 53. */
    xml: (method: string, path: string, body?: string) =>
      ask(
        "AWS",
        () => signed(path, { method, ...(body && { headers: { "content-type": "application/xml" }, body }) }),
        (response) => response.text(),
      ),
    /** Services that take a form and answer with XML: IAM, STS, RDS, ElastiCache. */
    form: (action: string, version: string, fields: Record<string, string>) =>
      ask(
        "AWS",
        () =>
          signed("/", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ Action: action, Version: version, ...fields }).toString(),
          }),
        (response) => response.text(),
      ),
  };
}
export { keysOfXml, tag as xmlField };

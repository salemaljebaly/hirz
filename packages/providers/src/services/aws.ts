import type { ConnectionSettings } from "@hirz/contracts";
import { type AwsKeys, aws, keysOfXml, xmlField } from "../aws";
import { type Fetch, ProviderError, renewing } from "../http";
import { allAtOnce, oneByOne, pages, syncing, type There } from "../sync";

export function awsConnection(settings: ConnectionSettings<"aws">, send: Fetch) {
  const { accessKeyId, secretAccessKey, role, externalId, region, endpoint } = settings;
  const own = async (): Promise<AwsKeys> => ({ accessKeyId, secretAccessKey, until: Number.POSITIVE_INFINITY });
  const sts = (keys: () => Promise<AwsKeys>) => aws({ keys, region, service: "sts", endpoint, send });
  const keys = role
    ? renewing(async () =>
        keysOfXml(
          await sts(own).form("AssumeRole", "2011-06-15", {
            RoleArn: role,
            RoleSessionName: "hirz",
            ...(externalId && { ExternalId: externalId }),
          }),
        ),
      )
    : own;
  return {
    region,
    service: (service: string, at = region) => aws({ keys, region: at, service, endpoint, send }),
    /** The same with another key, to see whether that one works. */
    with: (other: { accessKeyId: string; secretAccessKey: string }) => (service: string, at: string) =>
      aws({ keys: async () => other, region: at, service, endpoint, send }),
    check: async () => xmlField(await sts(keys).form("GetCallerIdentity", "2011-06-15", {}), "Arn") ?? "",
  };
}
export type AwsService = ReturnType<typeof awsConnection>;

export const isGone = (error: unknown) => error instanceof ProviderError && error.code === "ResourceNotFoundException";
/** One secret with everything in it is an object whose values are text. */
export const readObject = (text: string): Record<string, string> => {
  let found: unknown;
  try {
    found = JSON.parse(text);
  } catch {}
  if (!found || typeof found !== "object" || Array.isArray(found))
    throw new ProviderError("AWS", 400, "not_an_object", "The secret at AWS is not a JSON object.");
  return Object.fromEntries(
    Object.entries(found).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]),
  );
};

export const awsSecretsManager = syncing<AwsService, "aws-secrets-manager">("aws-secrets-manager", {
  place(service, { region, secret, key }) {
    const api = service.service("secretsmanager", region ?? service.region);
    const call = <T = any>(action: string, body: object) => api.json<T>(`secretsmanager.${action}`, body);
    const kms = key && { KmsKeyId: key };
    const create = async (Name: string, SecretString: string) => {
      const ClientRequestToken = crypto.randomUUID();
      try {
        await call("CreateSecret", { Name, SecretString, ClientRequestToken, ...kms });
      } catch (error) {
        // A deleted secret keeps its name for some days, and can be brought back.
        if (!(error instanceof ProviderError) || error.code !== "InvalidRequestException") throw error;
        await call("RestoreSecret", { SecretId: Name });
        await call("PutSecretValue", { SecretId: Name, SecretString, ClientRequestToken });
      }
    };
    const change = (SecretId: string, SecretString: string) =>
      call("PutSecretValue", { SecretId, SecretString, ClientRequestToken: crypto.randomUUID() });
    if (secret) {
      let there = false;
      return allAtOnce(
        async () => {
          try {
            const { SecretString = "{}" } = await call("GetSecretValue", { SecretId: secret });
            there = true;
            return Object.entries(readObject(SecretString)).map(([key, value]) => ({ key, value }));
          } catch (error) {
            if (isGone(error) || (error instanceof ProviderError && error.code === "InvalidRequestException"))
              return [];
            throw error;
          }
        },
        (next) => {
          const text = JSON.stringify(Object.fromEntries(next));
          return there ? change(secret, text) : create(secret, text);
        },
      );
    }
    type Entry = { Name: string; OwningService?: string };
    type Values = { SecretValues: { Name: string; SecretString?: string }[]; Errors?: { ErrorCode: string }[] };
    return {
      async read(wanted) {
        const names = await pages<Entry, string>(async (NextToken) => {
          const answer = await call("ListSecrets", { MaxResults: 100, ...(NextToken && { NextToken }) });
          return { items: answer.SecretList, next: answer.NextToken };
        });
        const found = new Map<string, There>(
          names.map(({ Name, OwningService }) => [Name, { key: Name, fixed: !!OwningService }]),
        );
        // Values of secrets that are none of our business are not asked for.
        const ours = names.map(({ Name }) => Name).filter((name) => wanted.has(name));
        for (let i = 0; i < ours.length; i += 20) {
          const answer = await call<Values>("BatchGetSecretValue", { SecretIdList: ours.slice(i, i + 20) });
          const [wrong] = answer.Errors ?? [];
          if (wrong) throw new ProviderError("AWS", 403, wrong.ErrorCode, `AWS refused: ${wrong.ErrorCode}.`);
          for (const { Name, SecretString } of answer.SecretValues)
            found.set(Name, { ...found.get(Name)!, value: SecretString ?? "" });
        }
        return [...found.values()];
      },
      apply: oneByOne({
        write: (name, value, was) => (was ? change(name, value) : create(name, value)),
        remove: ({ key }) => call("DeleteSecret", { SecretId: key, RecoveryWindowInDays: 7 }),
      }),
    };
  },
});

export const awsParameterStore = syncing<AwsService, "aws-parameter-store">("aws-parameter-store", {
  place(service, { region, path, key }) {
    const api = service.service("ssm", region ?? service.region);
    const call = <T = any>(action: string, body: object) => api.json<T>(`AmazonSSM.${action}`, body);
    type Parameter = { Name: string; Value: string };
    return {
      read: async () =>
        (
          await pages<Parameter, string>(async (NextToken) => {
            const answer = await call("GetParametersByPath", {
              Path: path,
              WithDecryption: true,
              MaxResults: 10,
              ...(NextToken && { NextToken }),
            });
            return { items: answer.Parameters, next: answer.NextToken };
          })
        ).map(({ Name, Value }) => ({ key: Name.slice(path.length + 1), value: Value })),
      apply: oneByOne(
        {
          write: (name, Value) =>
            call("PutParameter", {
              Name: `${path}/${name}`,
              Value,
              Type: "SecureString",
              Overwrite: true,
              // Only a value above 4 KB costs money.
              Tier: "Intelligent-Tiering",
              ...(key && { KeyId: key }),
            }),
          remove: ({ key: name }) => call("DeleteParameter", { Name: `${path}/${name}` }),
        },
        2,
      ),
    };
  },
});

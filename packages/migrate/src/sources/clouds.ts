import type { Leftover, MigrationSource } from "@hirz/contracts";
import { type AwsService, type Azure, type Google, manyAtOnce, orNone, pages, part, vaultOf } from "@hirz/providers";
import type { Found } from "../tree";
import { type Loose, layOut, objectIn } from "./layout";

const isText = (bytes: Buffer) => bytes.equals(Buffer.from(bytes.toString("utf8")));
const openObjects = (loose: Loose[], open: boolean): Loose[] =>
  open
    ? loose.map((one) => ({
        ...one,
        content: (typeof one.content === "string" && objectIn(one.content)) || one.content,
      }))
    : loose;
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
const finish = (
  title: string,
  loose: Loose[],
  leftovers: Leftover[],
  source: Pick<MigrationSource<"aws-secrets-manager">, "layout" | "environment" | "objects">,
): Found => {
  const found = layOut(title, openObjects(loose.sort(byPath), source.objects), source);
  found.leftovers.push(...leftovers);
  return found;
};

export async function readAwsSecrets(
  service: AwsService,
  source: MigrationSource<"aws-secrets-manager">,
): Promise<Found> {
  const api = service.service("secretsmanager", source.region ?? service.region);
  const call = <T = any>(action: string, body: object) => api.json<T>(`secretsmanager.${action}`, body);
  type Entry = {
    Name: string;
    Description?: string;
    Tags?: { Key: string; Value: string }[];
    RotationEnabled?: boolean;
    OwningService?: string;
  };
  const list = await pages<Entry, string>(async (NextToken) => {
    const answer = await call("ListSecrets", { MaxResults: 100, ...(NextToken && { NextToken }) });
    return { items: answer.SecretList, next: answer.NextToken };
  });
  const leftovers: Leftover[] = [];
  const loose: Loose[] = [];
  await manyAtOnce(
    list.filter(({ Name }) => Name.startsWith(source.prefix)),
    8,
    async ({ Name, Description, Tags = [], RotationEnabled, OwningService }) => {
      // Values that a service of AWS keeps for itself are changed by it.
      if (OwningService) return void leftovers.push({ kind: "managed-secret", name: Name });
      if (RotationEnabled) leftovers.push({ kind: "rotation", name: Name });
      const answer = await call("GetSecretValue", { SecretId: Name });
      const bytes = answer.SecretBinary && Buffer.from(answer.SecretBinary, "base64");
      if (bytes && !isText(bytes)) leftovers.push({ kind: "binary", name: Name });
      loose.push({
        path: Name,
        content: bytes ? (isText(bytes) ? bytes.toString() : answer.SecretBinary) : (answer.SecretString ?? ""),
        comment: Description,
        metadata: Object.fromEntries(Tags.map(({ Key, Value }) => [Key, Value])),
      });
    },
  );
  return finish("AWS Secrets Manager", loose, leftovers, source);
}

export async function readAwsParameters(
  service: AwsService,
  source: MigrationSource<"aws-parameter-store">,
): Promise<Found> {
  const api = service.service("ssm", source.region ?? service.region);
  type Parameter = { Name: string; Value: string; Type: string };
  const list = await pages<Parameter, string>(async (NextToken) => {
    const answer = await api.json<any>("AmazonSSM.GetParametersByPath", {
      Path: source.path || "/",
      Recursive: true,
      WithDecryption: true,
      MaxResults: 10,
      ...(NextToken && { NextToken }),
    });
    return { items: answer.Parameters, next: answer.NextToken };
  });
  const inside = source.path === "/" ? "" : source.path;
  const loose = list.map(({ Name, Value }): Loose => ({ path: Name.slice(inside.length), content: Value }));
  const leftovers = list
    .filter(({ Type }) => Type === "StringList")
    .map(({ Name }): Leftover => ({ kind: "value-type", name: Name }));
  return finish("AWS Parameter Store", loose, leftovers, source);
}

export async function readGoogleSecrets(
  service: Google,
  source: MigrationSource<"gcp-secret-manager">,
): Promise<Found> {
  const api = service.service("https://secretmanager.googleapis.com/v1");
  const base = `/projects/${part(source.project)}/secrets`;
  type Entry = {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    rotation?: object;
  };
  const list = await pages<Entry, string>(async (page) => {
    const answer = await api("GET", `${base}?pageSize=1000${page ? `&pageToken=${part(page)}` : ""}`);
    return { items: answer.secrets ?? [], next: answer.nextPageToken };
  });
  const leftovers: Leftover[] = [];
  const loose: Loose[] = [];
  await manyAtOnce(list, 4, async ({ name, labels, annotations, rotation }) => {
    const path = name.split("/").at(-1)!;
    const answer = await orNone(api("GET", `${base}/${part(path)}/versions/latest:access`));
    if (!answer) return void leftovers.push({ kind: "deleted-secret", name: path });
    if (rotation) leftovers.push({ kind: "rotation", name: path });
    const bytes = Buffer.from(answer.payload.data ?? "", "base64");
    if (!isText(bytes)) leftovers.push({ kind: "binary", name: path });
    const content = isText(bytes) ? bytes.toString() : bytes.toString("base64");
    loose.push({ path, content, metadata: { ...labels, ...annotations } });
  });
  return finish(source.project, loose, leftovers, source);
}

export async function readAzureVault(azure: Azure, source: MigrationSource<"azure-key-vault">): Promise<Found> {
  const { api, version } = vaultOf(azure, source.vault);
  type Entry = {
    id: string;
    managed?: boolean;
    contentType?: string;
    attributes?: { enabled?: boolean };
    tags?: Record<string, string>;
  };
  const list = await pages<Entry, string>(async (next = `/secrets?${version}&maxresults=25`) => {
    const answer = await api("GET", next);
    return { items: answer.value, next: answer.nextLink };
  });
  const leftovers: Leftover[] = [];
  const loose: Loose[] = [];
  await manyAtOnce(list, 8, async ({ id, managed, attributes, contentType, tags }) => {
    const path = id.split("/").at(-1)!;
    if (managed) return void leftovers.push({ kind: "certificate", name: path });
    if (attributes?.enabled === false) return void leftovers.push({ kind: "disabled-secret", name: path });
    const answer = await orNone(api("GET", `/secrets/${part(path)}?${version}`));
    if (answer) loose.push({ path, content: answer.value, metadata: { ...tags, ...(contentType && { contentType }) } });
  });
  return finish(source.vault.replace(/^https:\/\//, "").split(".")[0]!, loose, leftovers, source);
}

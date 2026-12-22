import type { MigrationKind, MigrationSource } from "@hirz/contracts";
import {
  type AwsService,
  type Azure,
  type Choice,
  type Doppler,
  type Google,
  type Infisical,
  type Service,
  syncChoices,
  type Vault,
} from "@hirz/providers";
import { prepare } from "./prepare";
import { readAwsParameters, readAwsSecrets, readAzureVault, readGoogleSecrets } from "./sources/clouds";
import { readDoppler } from "./sources/doppler";
import { readFiles } from "./sources/files";
import { readInfisical } from "./sources/infisical";
import { keyValueMounts, readVault } from "./sources/vault";
import type { Found, Tree } from "./tree";

export * from "./compare";
export { reader, slugOf } from "./prepare";
export * from "./tree";

type Reading = { [K in MigrationKind]: (service: never, source: MigrationSource<K>) => Found | Promise<Found> };
const readers: Reading = {
  infisical: (service: Infisical, source) => readInfisical(service, source),
  "hashicorp-vault": (service: Vault, source) => readVault(service, source),
  doppler: (service: Doppler, source) => readDoppler(service, source),
  "aws-secrets-manager": (service: AwsService, source) => readAwsSecrets(service, source),
  "aws-parameter-store": (service: AwsService, source) => readAwsParameters(service, source),
  "gcp-secret-manager": (service: Google, source) => readGoogleSecrets(service, source),
  "azure-key-vault": (service: Azure, source) => readAzureVault(service, source),
  files: (_, source) => readFiles(source),
};
/** Everything a source holds, with names and references as we write them. */
export async function readSource<K extends MigrationKind>(
  kind: K,
  source: MigrationSource<K>,
  service?: Service,
  environments?: Record<string, string>,
): Promise<Tree> {
  return prepare(await readers[kind](service as never, source), environments);
}

const dopplerProjects = async ({ everyPage }: Doppler) =>
  (await everyPage<{ id: string; name: string }>("/v3/projects?", "projects")).map(
    ({ id, name }): Choice => ({
      value: id,
      label: name,
    }),
  );
/** What there is to choose from, for a field of a source. */
export async function sourceChoices(kind: MigrationKind, field: string, service: Service): Promise<Choice[]> {
  if (kind === "doppler" && field === "project") return dopplerProjects(service as Doppler);
  if (kind === "infisical" || kind === "gcp-secret-manager") return syncChoices(kind, service, field, {});
  if (kind === "hashicorp-vault" && field === "mount") return keyValueMounts(service as Vault);
  return [];
}

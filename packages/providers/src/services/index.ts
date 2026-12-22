import type { ConnectionKind, ConnectionSettings, SyncKind, SyncTarget } from "@hirz/contracts";
import type { Fetch } from "../http";
import type { Choice, Connect, Service, Syncing, SyncPlace } from "../sync";
import { onePasswordConnection, onePasswordSync } from "./1password";
import { awsConnection, awsParameterStore, awsSecretsManager } from "./aws";
import { azureAppConfiguration, azureConnection, azureKeyVault, entraScim } from "./azure";
import { devopsConnection, devopsSync } from "./azure-devops";
import { bitbucketConnection, bitbucketSync } from "./bitbucket";
import { buildkiteConnection, buildkiteSync } from "./buildkite";
import { camundaConnection, camundaSync } from "./camunda";
import { checklyConnection, checklySync } from "./checkly";
import { chefConnection, chefSync } from "./chef";
import { circleConnection, circleSync } from "./circleci";
import { cloud66Connection, cloud66Sync } from "./cloud-66";
import { cloudflareConnection, cloudflarePages, cloudflareSecretsStore, cloudflareWorkers } from "./cloudflare";
import { convexConnection, convexSync } from "./convex";
import { coolifyConnection, coolifySync } from "./coolify";
import { databricksConnection, databricksSync } from "./databricks";
import { daytonaConnection, daytonaSync } from "./daytona";
import { devinConnection, devinSync } from "./devin";
import { digitalOceanConnection, digitalOceanSync } from "./digital-ocean";
import { dopplerConnection } from "./doppler";
import { flyConnection, flySync } from "./flyio";
import { githubApp, githubSync, githubToken } from "./github";
import { gitlabConnection, gitlabSync } from "./gitlab";
import { googleConnection, googleSecretManager } from "./google-cloud";
import { vaultConnection, vaultSync } from "./hashicorp-vault";
import { hasuraConnection, hasuraSync } from "./hasura-cloud";
import { herokuConnection, herokuSync } from "./heroku";
import { humanitecConnection, humanitecSync } from "./humanitec";
import { infisicalConnection, infisicalSync } from "./infisical";
import { jenkinsConnection, jenkinsSync } from "./jenkins";
import { keeperConnection, keeperSync } from "./keeper";
import { forgeConnection, forgeSync } from "./laravel-forge";
import { netlifyConnection, netlifySync } from "./netlify";
import { northflankConnection, northflankSync } from "./northflank";
import { ociConnection, ociSync } from "./oci";
import { octopusConnection, octopusSync } from "./octopus-deploy";
import { onaConnection, onaSync } from "./ona";
import { ovhConnection, ovhSync } from "./ovh";
import { portainerConnection, portainerSync } from "./portainer";
import { qoveryConnection, qoverySync } from "./qovery";
import { railwayConnection, railwaySync } from "./railway";
import { renderConnection, renderSync } from "./render";
import { rundeckConnection, rundeckSync } from "./rundeck";
import { snowflakeConnection, snowflakeSync } from "./snowflake";
import { spaceliftConnection, spaceliftSync } from "./spacelift";
import { supabaseConnection, supabaseSync } from "./supabase";
import { teamcityConnection, teamcitySync } from "./teamcity";
import { terraformConnection, terraformSync } from "./terraform-cloud";
import { travisConnection, travisSync } from "./travis-ci";
import { triggerConnection, triggerSync } from "./trigger-dev";
import { vercelConnection, vercelSync } from "./vercel";
import { windmillConnection, windmillSync } from "./windmill";
import { zabbixConnection, zabbixSync } from "./zabbix";

const connect: { [K in ConnectionKind]: Connect<K> } = {
  github: githubToken,
  "github-app": githubApp,
  aws: awsConnection,
  "hashicorp-vault": vaultConnection,
  vercel: vercelConnection,
  netlify: netlifyConnection,
  render: renderConnection,
  railway: railwayConnection,
  flyio: flyConnection,
  heroku: herokuConnection,
  "digital-ocean": digitalOceanConnection,
  cloudflare: cloudflareConnection,
  northflank: northflankConnection,
  qovery: qoveryConnection,
  supabase: supabaseConnection,
  gitlab: gitlabConnection,
  bitbucket: bitbucketConnection,
  "azure-devops": devopsConnection,
  circleci: circleConnection,
  buildkite: buildkiteConnection,
  jenkins: jenkinsConnection,
  teamcity: teamcityConnection,
  "travis-ci": travisConnection,
  "octopus-deploy": octopusConnection,
  "terraform-cloud": terraformConnection,
  spacelift: spaceliftConnection,
  "trigger-dev": triggerConnection,
  windmill: windmillConnection,
  rundeck: rundeckConnection,
  "laravel-forge": forgeConnection,
  checkly: checklyConnection,
  humanitec: humanitecConnection,
  "hasura-cloud": hasuraConnection,
  portainer: portainerConnection,
  coolify: coolifyConnection,
  "cloud-66": cloud66Connection,
  "1password": onePasswordConnection,
  infisical: infisicalConnection,
  databricks: databricksConnection,
  snowflake: snowflakeConnection,
  ovh: ovhConnection,
  chef: chefConnection,
  daytona: daytonaConnection,
  devin: devinConnection,
  ona: onaConnection,
  convex: convexConnection,
  camunda: camundaConnection,
  "keeper-password-manager": keeperConnection,
  zabbix: zabbixConnection,
  doppler: dopplerConnection,
  azure: azureConnection,
  "google-cloud": googleConnection,
  oci: ociConnection,
};
const syncings: { [K in SyncKind]: Syncing<any, K> } = {
  github: githubSync,
  "aws-secrets-manager": awsSecretsManager,
  "hashicorp-vault": vaultSync,
  vercel: vercelSync,
  netlify: netlifySync,
  render: renderSync,
  railway: railwaySync,
  flyio: flySync,
  heroku: herokuSync,
  "digital-ocean-app-platform": digitalOceanSync,
  "cloudflare-workers": cloudflareWorkers,
  "cloudflare-pages": cloudflarePages,
  "cloudflare-secrets-store": cloudflareSecretsStore,
  northflank: northflankSync,
  qovery: qoverySync,
  supabase: supabaseSync,
  gitlab: gitlabSync,
  bitbucket: bitbucketSync,
  "azure-devops": devopsSync,
  circleci: circleSync,
  buildkite: buildkiteSync,
  jenkins: jenkinsSync,
  teamcity: teamcitySync,
  "travis-ci": travisSync,
  "octopus-deploy": octopusSync,
  "terraform-cloud": terraformSync,
  spacelift: spaceliftSync,
  "trigger-dev": triggerSync,
  windmill: windmillSync,
  rundeck: rundeckSync,
  "laravel-forge": forgeSync,
  checkly: checklySync,
  humanitec: humanitecSync,
  "hasura-cloud": hasuraSync,
  portainer: portainerSync,
  coolify: coolifySync,
  "cloud-66": cloud66Sync,
  "1password": onePasswordSync,
  infisical: infisicalSync,
  databricks: databricksSync,
  snowflake: snowflakeSync,
  ovh: ovhSync,
  chef: chefSync,
  daytona: daytonaSync,
  devin: devinSync,
  ona: onaSync,
  convex: convexSync,
  camunda: camundaSync,
  "keeper-password-manager": keeperSync,
  zabbix: zabbixSync,
  "aws-parameter-store": awsParameterStore,
  "azure-key-vault": azureKeyVault,
  "azure-app-configuration": azureAppConfiguration,
  "azure-entra-id-scim": entraScim,
  "gcp-secret-manager": googleSecretManager,
  "oci-vault": ociSync,
};

export const service = <K extends ConnectionKind>(kind: K, settings: ConnectionSettings<K>, send: Fetch): Service =>
  connect[kind](settings, send);
export const syncPlace = <K extends SyncKind>(kind: K, from: Service, target: SyncTarget<K>): SyncPlace =>
  syncings[kind].place(from, target);
export async function syncChoices<K extends SyncKind>(
  kind: K,
  from: Service,
  field: string,
  target: Partial<SyncTarget<K>>,
): Promise<Choice[]> {
  const { choices = {} } = syncings[kind];
  const find = (choices as Record<string, (from: Service, target: object) => Promise<Choice[]>>)[field];
  return Object.hasOwn(choices, field) && find ? find(from, target) : [];
}

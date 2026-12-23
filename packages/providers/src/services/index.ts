import type {
  CertificateServiceKind,
  CertificateServiceSettings,
  ConnectionKind,
  ConnectionSettings,
  DecoyKind,
  DecoySettings,
  DeliveryKind,
  DeliverySettings,
  DynamicKind,
  DynamicSettings,
  RotationKind,
  RotationSettings,
  SyncKind,
  SyncTarget,
} from "@hirz/contracts";
import {
  acmeConnection,
  acmeOrders,
  godaddyConnection,
  godaddyOrders,
  letsEncryptConnection,
  letsEncryptOrders,
  zerosslConnection,
  zerosslOrders,
} from "../authorities/acme";
import { adcsOrders } from "../authorities/adcs";
import type { Ordering, Orders } from "../authorities/authority";
import { acmOrders, pcaOrders } from "../authorities/aws";
import { digicertConnection, digicertOrders } from "../authorities/digicert";
import { casOrders } from "../authorities/google-cloud";
import { sectigoConnection, sectigoOrders } from "../authorities/sectigo";
import { venafiConnection, venafiOrders } from "../authorities/venafi";
import type { Dynamic, Issuer, Naming, Rotating, Rotor } from "../credentials";
import { cassandraConnection, cassandraDynamic } from "../databases/cassandra";
import { clickhouseConnection, clickhouseDynamic, clickhouseRotation } from "../databases/clickhouse";
import { couchbaseConnection, couchbaseDynamic } from "../databases/couchbase";
import { elasticConnection, elasticDynamic } from "../databases/elasticsearch";
import { kafkaConnection, kafkaDynamic } from "../databases/kafka";
import { milvusConnection, milvusDynamic } from "../databases/milvus";
import { mongoConnection, mongoDynamic, mongoRotation } from "../databases/mongodb";
import { azureSqlDynamic, mssqlConnection, mssqlDynamic, mssqlRotation } from "../databases/mssql";
import { mysqlConnection, mysqlDynamic, mysqlRotation } from "../databases/mysql";
import { oracleConnection, oracleDynamic, oracleRotation } from "../databases/oracle";
import { postgresConnection, postgresDynamic, postgresRotation } from "../databases/postgresql";
import { rabbitConnection, rabbitDynamic } from "../databases/rabbitmq";
import { redisConnection, redisDynamic, redisRotation } from "../databases/redis";
import { aseConnection, aseDynamic } from "../databases/sap-ase";
import { hanaConnection, hanaDynamic } from "../databases/sap-hana";
import type { Reach } from "../databases/sql";
import { verticaConnection, verticaDynamic } from "../databases/vertica";
import { deliverings } from "../deliveries";
import type { Destination, Own } from "../deliveries/delivery";
import { f5Connection } from "../deliveries/f5";
import { impervaConnection } from "../deliveries/imperva";
import { kempConnection } from "../deliveries/kemp";
import { netscalerConnection } from "../deliveries/netscaler";
import { nutanixConnection } from "../deliveries/nutanix";
import { paloAltoConnection } from "../deliveries/palo-alto";
import type { Fetch } from "../http";
import { auth0Connection, auth0Rotation } from "../identities/auth0";
import { awsIamDynamic, awsKeyRotation, elasticacheDynamic, memorydbDynamic } from "../identities/aws";
import { entraDynamic, entraRotation } from "../identities/azure";
import { cloudflareTokenRotation, r2Rotation } from "../identities/cloudflare";
import { convexRotation, convexTeamConnection } from "../identities/convex";
import { databricksRotation } from "../identities/databricks";
import { datadogApplicationRotation, datadogConnection, datadogRotation } from "../identities/datadog";
import { dbtConnection, dbtRotation } from "../identities/dbt";
import { type Decoy, plantings } from "../identities/decoys";
import { fireworksConnection, fireworksRotation } from "../identities/fireworks";
import { githubDynamic } from "../identities/github";
import { gitlabAccountRotation, gitlabGroupRotation } from "../identities/gitlab";
import { googleDynamic, googleRotation } from "../identities/google-cloud";
import { iloConnection, iloRotation } from "../identities/hp-ilo";
import { apiConnectConnection, apiConnectDynamic } from "../identities/ibm-api-connect";
import { kubernetesConnection, kubernetesDynamic } from "../identities/kubernetes";
import { ldapConnection, ldapDynamic, ldapRotation } from "../identities/ldap";
import { litellmConnection, litellmRotation } from "../identities/litellm";
import { atlasConnection, atlasDynamic } from "../identities/mongodb-atlas";
import { neonConnection, neonDynamic } from "../identities/neon";
import { oauthConnection, oauthDynamic } from "../identities/oauth2";
import { oktaConnection, oktaRotation } from "../identities/okta";
import { openaiConnection, openaiRotation } from "../identities/openai";
import { openrouterConnection, openrouterDynamic, openrouterRotation } from "../identities/openrouter";
import { planetscaleConnection, planetscaleDynamic } from "../identities/planetscale";
import { salesforceConnection, salesforceRotation } from "../identities/salesforce";
import { snowflakeDynamic, snowflakeRotation } from "../identities/snowflake";
import { sshDynamic } from "../identities/ssh";
import { sshConnection, unixRotation } from "../identities/ssh-server";
import { stripeConnection, stripeRotation } from "../identities/stripe";
import { supabaseRotation } from "../identities/supabase";
import { tailscaleConnection, tailscaleDynamic } from "../identities/tailscale";
import { totpDynamic } from "../identities/totp";
import { windowsConnection, windowsRotation } from "../identities/windows";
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
  cassandra: cassandraConnection,
  clickhouse: clickhouseConnection,
  couchbase: couchbaseConnection,
  elasticsearch: elasticConnection,
  kafka: kafkaConnection,
  milvus: milvusConnection,
  mongodb: mongoConnection,
  mssql: mssqlConnection,
  mysql: mysqlConnection,
  oracle: oracleConnection,
  postgresql: postgresConnection,
  rabbitmq: rabbitConnection,
  redis: redisConnection,
  "sap-ase": aseConnection,
  "sap-hana": hanaConnection,
  vertica: verticaConnection,
  "mongodb-atlas": atlasConnection,
  auth0: auth0Connection,
  "convex-team": convexTeamConnection,
  datadog: datadogConnection,
  dbt: dbtConnection,
  fireworks: fireworksConnection,
  "hp-ilo": iloConnection,
  "ibm-api-connect": apiConnectConnection,
  kubernetes: kubernetesConnection,
  ldap: ldapConnection,
  litellm: litellmConnection,
  neon: neonConnection,
  oauth2: oauthConnection,
  okta: oktaConnection,
  "openai-admin": openaiConnection,
  openrouter: openrouterConnection,
  planetscale: planetscaleConnection,
  salesforce: salesforceConnection,
  ssh: sshConnection,
  stripe: stripeConnection,
  tailscale: tailscaleConnection,
  winrm: windowsConnection,
  "lets-encrypt": letsEncryptConnection,
  acme: acmeConnection,
  zerossl: zerosslConnection,
  godaddy: godaddyConnection,
  digicert: digicertConnection,
  sectigo: sectigoConnection,
  venafi: venafiConnection,
  f5: f5Connection,
  netscaler: netscalerConnection,
  kemp: kempConnection,
  imperva: impervaConnection,
  nutanix: nutanixConnection,
  "palo-alto": paloAltoConnection,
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

const dynamics: { [K in DynamicKind]: Dynamic<any, K> } = {
  postgresql: postgresDynamic,
  mysql: mysqlDynamic,
  mssql: mssqlDynamic,
  "azure-sql-database": azureSqlDynamic,
  oracle: oracleDynamic,
  clickhouse: clickhouseDynamic,
  cassandra: cassandraDynamic,
  vertica: verticaDynamic,
  "sap-ase": aseDynamic,
  "sap-hana": hanaDynamic,
  "mongo-db": mongoDynamic,
  redis: redisDynamic,
  couchbase: couchbaseDynamic,
  "elastic-search": elasticDynamic,
  kafka: kafkaDynamic,
  "rabbit-mq": rabbitDynamic,
  milvus: milvusDynamic,
  "aws-elasticache": elasticacheDynamic,
  "aws-iam": awsIamDynamic,
  "aws-memorydb": memorydbDynamic,
  "azure-entra-id": entraDynamic,
  "gcp-iam": googleDynamic,
  github: githubDynamic,
  "ibm-api-connect": apiConnectDynamic,
  kubernetes: kubernetesDynamic,
  ldap: ldapDynamic,
  "mongo-atlas": atlasDynamic,
  neon: neonDynamic,
  oauth2: oauthDynamic,
  openrouter: openrouterDynamic,
  planetscale: planetscaleDynamic,
  snowflake: snowflakeDynamic,
  ssh: sshDynamic,
  tailscale: tailscaleDynamic,
  totp: totpDynamic,
};
const rotations: { [K in RotationKind]: Rotating<any, K> } = {
  "postgres-credentials": postgresRotation,
  "mysql-credentials": mysqlRotation,
  "mssql-credentials": mssqlRotation,
  "oracledb-credentials": oracleRotation,
  "clickhouse-credentials": clickhouseRotation,
  "mongodb-credentials": mongoRotation,
  "redis-credentials": redisRotation,
  "auth0-client-secret": auth0Rotation,
  "aws-iam-user-secret": awsKeyRotation,
  "azure-client-secret": entraRotation,
  "cloudflare-api-token": cloudflareTokenRotation,
  "cloudflare-r2-access-key": r2Rotation,
  "convex-access-key": convexRotation,
  "databricks-service-principal-secret": databricksRotation,
  "datadog-api-key": datadogRotation,
  "datadog-application-key-secret": datadogApplicationRotation,
  "dbt-service-token": dbtRotation,
  "fireworks-api-key": fireworksRotation,
  "gcp-service-account-key": googleRotation,
  "gitlab-group-access-token": gitlabGroupRotation,
  "gitlab-service-account-token": gitlabAccountRotation,
  "hp-ilo-local-account": iloRotation,
  "ldap-password": ldapRotation,
  "litellm-api-key": litellmRotation,
  "okta-client-secret": oktaRotation,
  "openai-service-account": openaiRotation,
  "openrouter-api-key": openrouterRotation,
  "salesforce-oauth-credentials": salesforceRotation,
  "snowflake-user-key-pair": snowflakeRotation,
  "stripe-api-key": stripeRotation,
  "supabase-api-key": supabaseRotation,
  "unix-linux-local-account": unixRotation,
  "windows-local-account": windowsRotation,
};
const orderings: { [K in CertificateServiceKind]: Ordering<any, K> } = {
  "lets-encrypt": letsEncryptOrders,
  zerossl: zerosslOrders,
  acme: acmeOrders,
  digicert: digicertOrders,
  sectigo: sectigoOrders,
  godaddy: godaddyOrders,
  venafi: venafiOrders,
  "aws-acm": acmOrders,
  "aws-pca": pcaOrders,
  "gcp-cas": casOrders,
  adcs: adcsOrders,
};

export const service = <K extends ConnectionKind>(
  kind: K,
  settings: ConnectionSettings<K>,
  send: Fetch,
  reach: Reach,
): Service => connect[kind](settings, send, reach);
export const syncPlace = <K extends SyncKind>(kind: K, from: Service, target: SyncTarget<K>): SyncPlace =>
  syncings[kind].place(from, target);
type Find = (from: Service | undefined, settings: object) => Promise<Choice[]>;
const choose = async (choices: object = {}, field: string, from: Service | undefined, settings: object) =>
  Object.hasOwn(choices, field) ? (choices as Record<string, Find>)[field]!(from, settings) : [];
export const syncChoices = <K extends SyncKind>(
  kind: K,
  from: Service,
  field: string,
  target: Partial<SyncTarget<K>>,
) => choose(syncings[kind].choices, field, from, target);

/** Whatever makes credentials for a short time, and how their names have to look. */
export const issuer = <K extends DynamicKind>(
  kind: K,
  from: Service | undefined,
  settings: DynamicSettings<K>,
): Issuer & { naming: Naming | undefined } => ({
  ...dynamics[kind].issuer(from, settings),
  naming: dynamics[kind].naming,
});
export const prepared = <K extends DynamicKind>(kind: K, settings: DynamicSettings<K>) =>
  dynamics[kind].prepare?.(settings);
export const dynamicChoices = (kind: DynamicKind, from: Service | undefined, field: string, settings: object) =>
  choose(dynamics[kind].choices, field, from, settings);
export const rotor = <K extends RotationKind>(kind: K, from: Service, settings: RotationSettings<K>): Rotor =>
  rotations[kind].rotor(from, settings);
export const rotationPassword = (kind: RotationKind) => rotations[kind].password;
export const rotationChoices = (kind: RotationKind, from: Service, field: string, settings: object) =>
  choose(rotations[kind].choices, field, from, settings);
/** An authority of others, and what it was asked. */
export const certificateOrders = <K extends CertificateServiceKind>(
  kind: K,
  from: Service,
  settings: CertificateServiceSettings<K>,
): Orders => orderings[kind].orders(from, settings);
export const certificateChoices = (kind: CertificateServiceKind, from: Service, field: string, settings: object) =>
  choose(orderings[kind].choices, field, from, settings);
/** A place that shows a certificate to others. */
export const destination = <K extends DeliveryKind>(
  kind: K,
  to: Service,
  settings: DeliverySettings<K>,
  own: Own,
): Destination => deliverings[kind].to(to, settings, own);
export const deliveryChoices = (kind: DeliveryKind, from: Service, field: string, settings: object) =>
  choose(deliverings[kind].choices, field, from, settings);
/** A credential that opens nothing, and who tried it. */
export const decoy = <K extends DecoyKind>(kind: K, from: Service, settings: DecoySettings<K>): Decoy =>
  plantings[kind](from, settings);

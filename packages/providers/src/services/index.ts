import type { ConnectionKind, ConnectionSettings, SyncKind, SyncTarget } from "@hirz/contracts";
import type { Fetch } from "../http";
import type { Choice, Connect, Service, Syncing, SyncPlace } from "../sync";
import { awsConnection, awsSecretsManager } from "./aws";
import { cloudflareConnection, cloudflarePages, cloudflareSecretsStore, cloudflareWorkers } from "./cloudflare";
import { digitalOceanConnection, digitalOceanSync } from "./digital-ocean";
import { flyConnection, flySync } from "./flyio";
import { githubApp, githubSync, githubToken } from "./github";
import { vaultConnection, vaultSync } from "./hashicorp-vault";
import { herokuConnection, herokuSync } from "./heroku";
import { netlifyConnection, netlifySync } from "./netlify";
import { northflankConnection, northflankSync } from "./northflank";
import { qoveryConnection, qoverySync } from "./qovery";
import { railwayConnection, railwaySync } from "./railway";
import { renderConnection, renderSync } from "./render";
import { supabaseConnection, supabaseSync } from "./supabase";
import { vercelConnection, vercelSync } from "./vercel";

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

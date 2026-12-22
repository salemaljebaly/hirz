import type { ConnectionKind, ConnectionSettings, SyncKind, SyncTarget } from "@hirz/contracts";
import type { Fetch } from "../http";
import type { Choice, Connect, Service, Syncing, SyncPlace } from "../sync";
import { awsConnection, awsSecretsManager } from "./aws";
import { githubApp, githubSync, githubToken } from "./github";
import { vaultConnection, vaultSync } from "./hashicorp-vault";

const connect: { [K in ConnectionKind]: Connect<K> } = {
  github: githubToken,
  "github-app": githubApp,
  aws: awsConnection,
  "hashicorp-vault": vaultConnection,
};
const syncings: { [K in SyncKind]: Syncing<any, K> } = {
  github: githubSync,
  "aws-secrets-manager": awsSecretsManager,
  "hashicorp-vault": vaultSync,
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

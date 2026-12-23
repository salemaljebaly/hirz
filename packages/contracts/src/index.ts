import { accountSearches, accountSessions, accounts, accountTemplates } from "./accounts";
import { agentAsks, agentServices, agentSessions, broker, bundles, proxies, skills } from "./agent-work";
import { policies, requests } from "./approvals";
import { audit } from "./audit";
import { billing } from "./billing";
import { certificateDeliveries } from "./certificate-deliveries";
import {
  authorities,
  certificateClients,
  certificateProfiles,
  certificateSearches,
  certificates,
} from "./certificates";
import { connections } from "./connections";
import { decoys } from "./decoys";
import { dynamic } from "./dynamic";
import { events, notices, webhooks } from "./events";
import { gateways } from "./gateways";
import { insights } from "./insights";
import { keys } from "./keys";
import { kmip } from "./kmip";
import { machines, machineTemplates } from "./machines";
import { migrations } from "./migrations";
import { mobile } from "./mobile";
import { agents, devices, jobs, organizations, tokens } from "./organizations";
import { folders, projects, rules, secrets, shares } from "./projects";
import { rotations } from "./rotations";
import { leaks, repositories } from "./scanning";
import { server } from "./server";
import { directories, oauthApps, signIn } from "./sign-in";
import { syncs } from "./syncs";
import { groups, templates } from "./teams";

export * from "./accounts";
export * from "./agent-work";
export * from "./approvals";
export * from "./audit";
export * from "./billing";
export * from "./certificate-deliveries";
export * from "./certificate-services";
export * from "./certificates";
export * from "./connections";
export * from "./decoys";
export * from "./dynamic";
export * from "./errors";
export * from "./events";
export * from "./gateways";
export * from "./insights";
export * from "./keys";
export * from "./machines";
export * from "./migrations";
export * from "./mobile";
export * from "./openapi";
export * from "./organizations";
export * from "./plans";
export * from "./projects";
export * from "./rotations";
export * from "./route";
export * from "./scanning";
export * from "./server";
export * from "./sign-in";
export * from "./syncs";
export * from "./teams";

/** The whole API. A route that is not here does not exist. */
export const contract = {
  organizations,
  groups,
  templates,
  machines,
  machineTemplates,
  signIn,
  directories,
  oauthApps,
  tokens,
  devices,
  agents,
  agentServices,
  skills,
  bundles,
  agentSessions,
  agentAsks,
  proxies,
  broker,
  audit,
  jobs,
  projects,
  folders,
  secrets,
  rules,
  policies,
  requests,
  shares,
  insights,
  connections,
  gateways,
  syncs,
  rotations,
  dynamic,
  decoys,
  keys,
  kmip,
  authorities,
  certificateProfiles,
  certificateClients,
  certificateSearches,
  certificateDeliveries,
  certificates,
  repositories,
  leaks,
  accounts,
  accountTemplates,
  accountSessions,
  accountSearches,
  migrations,
  mobile,
  webhooks,
  events,
  notices,
  server,
  billing,
};
export type Contract = typeof contract;
export * from "./client";

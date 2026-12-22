import { policies, requests } from "./approvals";
import { audit } from "./audit";
import { connections } from "./connections";
import { events, notices, webhooks } from "./events";
import { insights } from "./insights";
import { machines, machineTemplates } from "./machines";
import { migrations } from "./migrations";
import { agents, devices, jobs, organizations, tokens } from "./organizations";
import { folders, projects, rules, secrets, shares } from "./projects";
import { directories, oauthApps, signIn } from "./sign-in";
import { syncs } from "./syncs";
import { groups, templates } from "./teams";

export * from "./approvals";
export * from "./audit";
export * from "./connections";
export * from "./errors";
export * from "./events";
export * from "./insights";
export * from "./machines";
export * from "./migrations";
export * from "./openapi";
export * from "./organizations";
export * from "./projects";
export * from "./route";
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
  syncs,
  migrations,
  webhooks,
  events,
  notices,
};
export type Contract = typeof contract;
export * from "./client";

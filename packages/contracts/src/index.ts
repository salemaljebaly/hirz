import { policies, requests } from "./approvals";
import { machines, machineTemplates } from "./machines";
import { agents, audit, devices, jobs, organizations, tokens } from "./organizations";
import { folders, projects, rules, secrets, shares } from "./projects";
import { groups, templates } from "./teams";

export * from "./approvals";
export * from "./errors";
export * from "./machines";
export * from "./openapi";
export * from "./organizations";
export * from "./projects";
export * from "./route";
export * from "./teams";

/** The whole API. A route that is not here does not exist. */
export const contract = {
  organizations,
  groups,
  templates,
  machines,
  machineTemplates,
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
};
export type Contract = typeof contract;
export * from "./client";

import { agents, audit, devices, jobs, organizations, tokens } from "./organizations";
import { folders, projects, rules, secrets, shares } from "./projects";

export * from "./errors";
export * from "./openapi";
export * from "./organizations";
export * from "./projects";
export * from "./route";

/** The whole API. A route that is not here does not exist. */
export const contract = {
  organizations,
  tokens,
  devices,
  agents,
  audit,
  jobs,
  projects,
  folders,
  secrets,
  rules,
  shares,
};
export type Contract = typeof contract;
export * from "./client";

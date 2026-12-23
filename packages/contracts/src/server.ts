import { z } from "zod";
import { PlanSizes } from "./billing";
import { timeZone } from "./organizations";
import { planNames } from "./plans";
import { done, flag, get, id, name, page, paging, patch, post, put, when } from "./route";

/**
 * For the people who run a server. They manage its organisations and its
 * people. Nothing here holds a secret, its name, or the name of a project.
 */
export const organizationStates = ["open", "suspended", "closed"] as const;
export const ServerOrganization = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  parentId: id.nullable(),
  state: z.enum(organizationStates),
  reason: z.string().nullable(),
  /** Nothing on a server that sells no plans. */
  plan: z.enum(planNames).nullable(),
  /** When a closed one is deleted for good. */
  deletedAt: when.nullable(),
  members: z.number(),
  projects: z.number(),
  secrets: z.number(),
  createdAt: when,
});
export const ServerPerson = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  administrator: z.boolean(),
  blocked: z.boolean(),
  secondFactor: z.boolean(),
  organizations: z.number(),
  lastSeenAt: when.nullable(),
  createdAt: when,
});
const search = z.string().max(100).optional();

export const server = {
  overview: get("/v1/server", {
    summary: "How the server is doing",
    access: "server",
    quiet: true,
    response: z.object({
      version: z.string(),
      signUp: z.enum(["open", "invited"]),
      mail: z.boolean(),
      counts: z.object({
        organizations: z.number(),
        people: z.number(),
        projects: z.number(),
        secrets: z.number(),
        machines: z.number(),
      }),
      databaseBytes: z.number(),
      /** What the worker has to do. `late` is waiting for more than five minutes. */
      jobs: z.object({ waiting: z.number(), late: z.number(), failed: z.number() }),
    }),
  }),
  organizations: get("/v1/server/organizations", {
    summary: "Organisations on this server",
    access: "server",
    quiet: true,
    query: { ...paging, search, state: z.enum(organizationStates).optional() },
    response: page(ServerOrganization),
  }),
  makeOrganization: post("/v1/server/organizations", {
    summary: "Make an organisation for somebody else and invite its owner",
    access: "server",
    status: 201,
    body: z.object({
      name,
      timeZone: timeZone.default("UTC"),
      owner: z
        .email()
        .max(200)
        .transform((text) => text.toLowerCase()),
    }),
    response: z.object({ organization: ServerOrganization, link: z.string() }),
  }),
  suspendOrganization: post("/v1/server/organizations/{organization}/suspend", {
    summary: "Let nobody into an organisation for now",
    access: "server",
    body: z.object({ reason: z.string().trim().min(3).max(300).describe("Its members see this.") }),
    response: ServerOrganization,
  }),
  closeOrganization: post("/v1/server/organizations/{organization}/close", {
    summary: "Close an organisation. It is deleted after 30 days",
    access: "server",
    body: z.object({ name: z.string().describe("The name of the organisation, to be sure.") }),
    response: ServerOrganization,
  }),
  openOrganization: post("/v1/server/organizations/{organization}/open", {
    summary: "Open an organisation again",
    access: "server",
    response: ServerOrganization,
  }),
  setPlan: put("/v1/server/organizations/{organization}/plan", {
    summary: "Agree on a plan, a price or a size with one organisation",
    access: "server",
    body: z.object({
      plan: z.enum(planNames),
      cents: z.number().int().min(0).nullable().default(null).describe("A month, instead of what the plan costs."),
      size: PlanSizes.partial().default({}).describe("Instead of what the plan has. `null` is without an end."),
    }),
    response: ServerOrganization,
  }),
  people: get("/v1/server/people", {
    summary: "People on this server",
    access: "server",
    quiet: true,
    query: { ...paging, search, administrators: flag, blocked: flag },
    response: page(ServerPerson),
  }),
  updatePerson: patch("/v1/server/people/{person}", {
    summary: "Block a person, or let them run the server",
    access: "server",
    body: z.object({ administrator: z.boolean(), blocked: z.boolean() }).partial(),
    response: ServerPerson,
  }),
  signOutPerson: post("/v1/server/people/{person}/sign-out", {
    summary: "Sign a person out of every browser",
    access: "server",
    response: done,
  }),
  events: get("/v1/server/events", {
    summary: "What was done to this server",
    access: "server",
    quiet: true,
    query: paging,
    response: page(
      z.object({
        id,
        actor: z.string(),
        action: z.string(),
        target: z.string().nullable(),
        details: z.record(z.string(), z.unknown()),
        ip: z.string(),
        at: when,
      }),
    ),
  }),
};

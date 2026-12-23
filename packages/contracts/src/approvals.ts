import { z } from "zod";
import { path, SecretFile } from "./projects";
import { del, done, get, id, name, page, paging, patch, post, secret, slug, when } from "./route";

/** An outside system that may say yes instead of a person. Only a clear yes counts; silence, an error and a no leave the request open. */
export const AutoRule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pagerduty"), schedule: z.string().max(40).describe("Whoever is on call in it.") }),
  z.object({
    kind: z.literal("jira"),
    site: z.url(),
    statuses: z.array(z.string().max(60)).min(1).max(20).describe("The ticket has to be in one of these."),
  }),
  z.object({ kind: z.literal("servicenow"), site: z.url() }),
  z.object({ kind: z.literal("webhook"), url: z.url() }),
]);
export const ApprovalStep = z.object({
  approvers: z
    .array(z.object({ kind: z.enum(["user", "group"]), id: z.string().max(100) }))
    .max(50)
    .describe("Empty means every administrator of the project."),
  needed: z.number().int().min(1).max(20),
});
const Policy = z.object({
  id,
  kind: z.enum(["access", "change"]),
  name: z.string(),
  environments: z.array(z.string()),
  path: z.string(),
  steps: z.array(ApprovalStep),
  breakGlass: z.boolean(),
  maxHours: z.number().nullable(),
  auto: AutoRule.nullable(),
  createdAt: when,
});
const policyBody = z.object({
  kind: z.enum(["access", "change"]),
  name,
  environments: z.array(z.string().min(1).max(100)).min(1).max(50),
  path: z.string().max(500).default("/**"),
  steps: z.array(ApprovalStep).min(1).max(10),
  breakGlass: z
    .boolean()
    .default(false)
    .describe("In an emergency the person who asks may go on alone. Everybody hears about it."),
  maxHours: z.number().int().min(1).max(8760).nullable().default(null),
  auto: AutoRule.nullable().default(null),
  autoToken: secret(z.string().max(4000))
    .optional()
    .describe("How to sign in to that system. `user:password` for Jira and ServiceNow."),
});
export const policies = {
  list: get("/v1/projects/{project}/policies", {
    summary: "Approval policies",
    access: "policies.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Policy) }),
  }),
  create: post("/v1/projects/{project}/policies", {
    summary: "Protect a place: changes or access need an approval",
    access: "policies.manage",
    agent: "confirm",
    status: 201,
    body: policyBody,
    response: Policy,
  }),
  update: patch("/v1/projects/{project}/policies/{policy}", {
    summary: "Change a policy. Open requests keep the steps they started with",
    access: "policies.manage",
    agent: "never",
    body: z
      .object({
        name,
        environments: policyBody.shape.environments,
        path: z.string().max(500),
        steps: policyBody.shape.steps,
        breakGlass: z.boolean(),
        maxHours: z.number().int().min(1).max(8760).nullable(),
        auto: AutoRule.nullable(),
        autoToken: policyBody.shape.autoToken,
      })
      .partial(),
    response: Policy,
  }),
  delete: del("/v1/projects/{project}/policies/{policy}", {
    summary: "Remove a policy",
    access: "policies.manage",
    agent: "never",
    response: done,
  }),
};

export const askable = [
  "secrets.list",
  "secrets.read",
  "secrets.write",
  "secrets.delete",
  "dynamic.lease",
  "sessions.start",
] as const;
const status = z.enum(["open", "approved", "merged", "refused", "canceled", "expired", "outdated"]);
export const ApprovalRequest = z.object({
  id,
  project: z.object({ slug: z.string(), name: z.string() }),
  kind: z.enum(["access", "change", "certificate", "signing"]),
  status: status.describe("`outdated`: approved, but the target had changed meanwhile, so nothing was written."),
  requester: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  reason: z.string(),
  environment: z.string().describe("Empty for a certificate and for signing, which stand in none."),
  brokeGlass: z.boolean(),
  step: z.number().describe("The step that waits now, from 0."),
  steps: z.number(),
  mayReview: z.boolean(),
  mayBreakGlass: z.boolean(),
  policy: z.string().nullable(),
  createdAt: when,
  expiresAt: when,
  closedAt: when.nullable(),
});
export const ApprovalRequestDetails = ApprovalRequest.extend({
  ticket: z.string().nullable(),
  auto: z.enum(["waiting", "yes", "no", "unreachable"]).nullable(),
  access: z.object({ path: z.string(), actions: z.array(z.string()), hours: z.number().nullable() }).nullable(),
  certificate: z
    .object({
      profile: z.string(),
      names: z.array(z.string()),
      commonName: z.string().nullable(),
      days: z.number(),
      usages: z.array(z.string()),
    })
    .nullable(),
  signing: z.object({ key: z.string(), signatures: z.number(), hours: z.number() }).nullable(),
  changes: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      newName: z.string().nullable(),
      kind: z.enum(["create", "update", "delete"]),
      before: secret(z.string()).nullable(),
      after: secret(z.string()).nullable(),
      files: z
        .object({ before: SecretFile.nullable(), after: SecretFile.nullable() })
        .describe("Set for a side that is a file. Its value is then in base64."),
      changedMeanwhile: z.boolean(),
    }),
  ),
  approvals: z.array(
    z.object({
      step: z.number(),
      needed: z.number(),
      approvers: z.array(z.object({ kind: z.string(), name: z.string() })),
    }),
  ),
  reviews: z.array(
    z.object({
      step: z.number(),
      name: z.string(),
      decision: z.enum(["approve", "refuse"]),
      comment: z.string(),
      at: when,
    }),
  ),
});
export const requests = {
  list: get("/v1/requests", {
    summary: "Requests I made, may decide on, or may see",
    access: "signed-in",
    agent: "read",
    quiet: true,
    query: { ...paging, state: z.enum(["open", "closed"]).default("open"), project: z.string().max(100).optional() },
    response: page(ApprovalRequest),
  }),
  get: get("/v1/projects/{project}/requests/{request}", {
    summary: "One request and exactly what it would do",
    access: "project.read",
    agent: "read",
    quiet: "names-only",
    query: { reveal: z.union([z.boolean(), z.stringbool()]).default(false) },
    response: ApprovalRequestDetails,
  }),
  ask: post("/v1/projects/{project}/requests", {
    summary: "Ask for access for some time",
    access: "requests.create",
    agent: "write",
    status: 201,
    body: z.object({
      environment: slug.or(id),
      path: path.describe("The folder, with everything in it."),
      actions: z.array(z.enum(askable)).min(1),
      hours: z.number().int().min(1).max(8760).default(8),
      reason: z.string().trim().min(3).max(500),
      ticket: z.string().trim().max(60).optional(),
    }),
    response: ApprovalRequest,
  }),
  review: post("/v1/projects/{project}/requests/{request}/review", {
    summary: "Approve or refuse a request",
    access: "project.read",
    agent: "never",
    body: z.object({ decision: z.enum(["approve", "refuse"]), comment: z.string().max(500).default("") }),
    response: ApprovalRequest,
  }),
  breakGlass: post("/v1/projects/{project}/requests/{request}/break-glass", {
    summary: "Go on without an approval in an emergency. Everybody who could approve hears about it",
    access: "project.read",
    agent: "never",
    body: z.object({ reason: z.string().trim().min(10).max(500) }),
    response: ApprovalRequest,
  }),
  cancel: post("/v1/projects/{project}/requests/{request}/cancel", {
    summary: "Take a request back",
    access: "project.read",
    agent: "write",
    response: ApprovalRequest,
  }),
};

import { z } from "zod";
import { RuleSchema } from "./organizations";
import { del, done, get, id, name, page, paging, patch, post, slug, when } from "./route";

export const principal = z.object({ kind: z.enum(["user", "machine"]), id: z.string().max(100) });
export const Group = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  role: z.string().nullable().describe("A role in the organisation that everybody in the group gets."),
  members: z.number(),
  managedBy: z.string().nullable().describe("The directory that decides who is in it. Then it is not changed here."),
  createdAt: when,
});
export const groups = {
  list: get("/v1/groups", {
    summary: "Groups of people and machines",
    access: "groups.read",
    agent: "read",
    quiet: true,
    query: { search: z.string().max(100).optional() },
    response: z.object({ items: z.array(Group) }),
  }),
  create: post("/v1/groups", {
    summary: "Make a group",
    access: "groups.manage",
    agent: "write",
    status: 201,
    body: z.object({ name, slug: slug.optional(), role: slug.nullable().default(null) }),
    response: Group,
  }),
  update: patch("/v1/groups/{group}", {
    summary: "Change a group",
    access: "groups.manage",
    agent: "confirm",
    body: z.object({ name, role: slug.nullable() }).partial(),
    response: Group,
  }),
  delete: del("/v1/groups/{group}", {
    summary: "Delete a group and the access it gave",
    access: "groups.manage",
    agent: "confirm",
    response: done,
  }),
  members: get("/v1/groups/{group}/members", {
    summary: "Who is in a group",
    access: "groups.read",
    agent: "read",
    quiet: true,
    query: paging,
    response: page(principal.extend({ name: z.string(), email: z.string().nullable() })),
  }),
  add: post("/v1/groups/{group}/members", {
    summary: "Put a person or a machine into a group",
    access: "groups.manage",
    agent: "confirm",
    body: principal,
    response: done,
  }),
  remove: del("/v1/groups/{group}/members/{kind}/{principal}", {
    summary: "Take a person or a machine out of a group",
    access: "groups.manage",
    agent: "confirm",
    response: done,
  }),
};

const Step = z.object({
  approvers: z.array(z.object({ kind: z.enum(["user", "group"]), id: z.string().max(100) })).max(50),
  needed: z.number().int().min(1).max(20),
});
export const TemplateContent = z.object({
  environments: z.array(z.object({ name, slug })).min(1).max(50),
  groups: z
    .array(z.object({ slug, role: slug }))
    .max(50)
    .default([]),
  roles: z
    .array(z.object({ slug, name, description: z.string().max(300).default(""), rules: z.array(RuleSchema).max(100) }))
    .max(20)
    .default([])
    .describe("Roles of your own that these groups use. They are made if they do not exist yet."),
  policies: z
    .array(
      z.object({
        kind: z.enum(["access", "change"]),
        name,
        environments: z.array(z.string().max(100)).min(1).max(50),
        path: z.string().max(500).default("/**"),
        steps: z.array(Step).min(1).max(10),
        breakGlass: z.boolean().default(false),
        maxHours: z.number().int().min(1).max(8760).nullable().default(null),
      }),
    )
    .max(50)
    .default([]),
});
export const Template = z.object({
  id,
  name: z.string(),
  description: z.string(),
  content: TemplateContent,
  createdAt: when,
});
export const templates = {
  list: get("/v1/templates", {
    summary: "Project templates",
    access: "templates.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Template) }),
  }),
  create: post("/v1/templates", {
    summary: "Make a template, by hand or from a project that is already right",
    access: "templates.manage",
    agent: "write",
    status: 201,
    body: z
      .object({
        name,
        description: z.string().max(300).default(""),
        content: TemplateContent.optional(),
        project: z.string().max(100).optional().describe("Take the content from this project."),
      })
      .refine((v) => !!v.content !== !!v.project, "Give either the content or a project."),
    response: Template,
  }),
  update: patch("/v1/templates/{template}", {
    summary: "Change a template. Projects that were made from it stay as they are",
    access: "templates.manage",
    agent: "confirm",
    body: z.object({ name, description: z.string().max(300), content: TemplateContent }).partial(),
    response: Template,
  }),
  delete: del("/v1/templates/{template}", {
    summary: "Delete a template",
    access: "templates.manage",
    agent: "confirm",
    response: done,
  }),
};

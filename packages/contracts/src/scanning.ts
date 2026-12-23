import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, page, paging, post, slug, when } from "./route";

/** Services whose repositories can be read. */
export const repositoryKinds = ["github-app", "github", "gitlab", "bitbucket"] as const satisfies ConnectionKind[];
export type RepositoryKind = (typeof repositoryKinds)[number];

export const Repository = z.object({
  id,
  name: z.string().describe("As the service calls it, such as acme/shop."),
  url: z.string(),
  connection: z.object({ id, kind: z.enum(repositoryKinds), name: z.string() }),
  state: z
    .enum(["new", "reading", "watched", "failing"])
    .describe("new: its history was never read. failing: it cannot be read now."),
  told: z.boolean().describe("The service says when something is pushed. Without that it is asked every 30 seconds."),
  commits: z.number().describe("How many were read."),
  partial: z.boolean().describe("Its history is so long that only the end of it was read."),
  open: z.number().describe("Leaked secrets that nobody has dealt with."),
  lastLookAt: when.nullable(),
  problem: z.string().nullable(),
  createdAt: when,
});
export const leakStates = ["open", "changed", "fine"] as const;
export const Leak = z.object({
  id,
  repository: z.object({ id, name: z.string() }),
  rule: z.string().describe("What found it, such as github-token."),
  title: z.string().describe("What it is, such as a GitHub token."),
  name: z.string().nullable().describe("The name that stands beside it, such as DB_PASSWORD."),
  shown: z.string().describe("Its first and last characters. The rest is not kept here."),
  path: z.string(),
  line: z.number(),
  commit: z.string(),
  link: z.string().describe("The line at the service."),
  author: z.string(),
  committedAt: when,
  foundAt: when,
  state: z
    .enum(leakStates)
    .describe("changed: the secret does not open anything any more. fine: somebody said that it may stay."),
  closed: z.object({ at: when, by: z.string(), note: z.string().nullable() }).nullable(),
  secret: z
    .object({
      id,
      name: z.string(),
      environment: slug,
      path: z.string(),
      rotation: z
        .object({ id, name: z.string(), state: z.string(), oldEndsAt: when.nullable() })
        .nullable()
        .describe("What changes it by itself."),
    })
    .nullable()
    .describe("The secret of this project that has the leaked value. Only for those who may read that secret."),
});
const see = { access: "scanning.read", agent: "read", quiet: true } as const;
const manage = { access: "scanning.manage", agent: "write" } as const;
const base = "/v1/projects/{project}";
const repository = `${base}/repositories/{repository}` as const;
const leak = `${base}/leaks/{leak}` as const;

export const repositories = {
  list: get(`${base}/repositories`, {
    summary: "Repositories that are read for leaked secrets",
    ...see,
    response: z.object({ items: z.array(Repository) }),
  }),
  choices: get(`${base}/repository-choices`, {
    summary: "Repositories that a connection can see",
    access: "scanning.manage",
    agent: "read",
    quiet: true,
    query: { connection: id },
    response: z.object({
      items: z.array(z.object({ name: z.string(), url: z.string(), watched: z.boolean() })),
    }),
  }),
  add: post(`${base}/repositories`, {
    summary: "Read repositories for leaked secrets, now and after every push",
    ...manage,
    status: 201,
    body: z.object({
      connection: main(id),
      repositories: main(z.array(z.string().min(1).max(300)).min(1).max(100)).describe("Names, such as acme/shop."),
    }),
    response: z.object({ items: z.array(Repository) }),
  }),
  look: post(`${repository}/look`, { summary: "Look for something new now", ...manage, response: Repository }),
  remove: del(repository, {
    summary: "Stop reading a repository, and forget what was found in it",
    ...manage,
    response: done,
  }),
};
export const leaks = {
  list: get(`${base}/leaks`, {
    summary: "Secrets that were found in repositories, newest first",
    ...see,
    query: {
      ...paging,
      state: z.enum([...leakStates, "all"]).default("open"),
      repository: id.optional(),
      search: z.string().trim().max(200).optional().describe("In the path, the name and the author."),
    },
    response: page(Leak).extend({ counts: z.object({ open: z.number(), changed: z.number(), fine: z.number() }) }),
  }),
  get: get(leak, { summary: "One leaked secret, and what can be done about it", ...see, response: Leak }),
  close: post(`${leak}/close`, {
    summary: "Say that a leaked secret was changed where it is used, or that it may stay",
    ...manage,
    body: z.object({
      as: main(z.enum(["changed", "fine"])),
      note: main(z.string().trim().max(500).optional()).describe("Why it may stay, for whoever looks at it later."),
    }),
    response: Leak,
  }),
  reopen: post(`${leak}/reopen`, { summary: "Look at a leaked secret again", ...manage, response: Leak }),
};

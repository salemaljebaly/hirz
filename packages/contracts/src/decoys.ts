import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, name, page, paging, post, slug, when } from "./route";

export type DecoyFacts = {
  title: string;
  connection: ConnectionKind[];
  settings: z.ZodObject;
  /** What it consists of, and the usual names of the secrets. */
  fields: Record<string, string>;
  /** The variable that sends the programs of this service to another address. */
  trap: string;
};
const trap = (text: string) => main(z.boolean()).describe(text);
/** Credentials that open nothing and that nobody uses. Whoever tries one gives themselves away. */
export const decoyKinds = {
  "aws-iam": {
    title: "AWS access key",
    connection: ["aws"],
    settings: z.object({
      user: main(
        z
          .string()
          .regex(/^[\w+=,.@-]{1,50}$/, "Use letters, digits and +=,.@-")
          .default("backup-runner"),
      ).describe("The name of the user at AWS. Whoever tries the key can see it, so choose one that looks real."),
      trap: trap(
        "Also plant an address of ours in AWS_ENDPOINT_URL. It tells sooner, but it can be recognised.",
      ).default(false),
    }),
    fields: { accessKeyId: "AWS_ACCESS_KEY_ID", secretAccessKey: "AWS_SECRET_ACCESS_KEY" },
    trap: "AWS_ENDPOINT_URL",
  },
  openai: {
    title: "OpenAI key",
    connection: ["openai-admin"],
    settings: z.object({
      project: main(z.string().trim().min(1).max(50).default("Internal tools")).describe(
        "The name of the project that is made for it at OpenAI.",
      ),
      trap: trap(
        "Also plant an address of ours in OPENAI_BASE_URL. Without it OpenAI only tells when the key was used, not from where.",
      ).default(true),
    }),
    fields: { apiKey: "OPENAI_API_KEY" },
    trap: "OPENAI_BASE_URL",
  },
} as const satisfies Record<string, DecoyFacts>;
export type DecoyKind = keyof typeof decoyKinds;
export type DecoySettings<K extends DecoyKind> = z.output<(typeof decoyKinds)[K]["settings"]>;
export const decoyKindNames = Object.keys(decoyKinds) as [DecoyKind, ...DecoyKind[]];

export const Decoy = z.object({
  id,
  name: z.string(),
  kind: z.enum(decoyKindNames),
  connection: z.object({ id, name: z.string() }),
  environment: slug,
  path: z.string(),
  settings: z.record(z.string(), z.unknown()),
  names: z.array(z.string()).describe("The secrets that hold it."),
  uses: z.number(),
  lastUse: when.nullable(),
  checkedAt: when.nullable(),
  problem: z.string().nullable().describe("Why the other service cannot be asked."),
  createdAt: when,
});
export const DecoyUse = z.object({
  id,
  at: when,
  address: z.string().nullable(),
  client: z.string().nullable(),
  what: z.string().nullable().describe("What was tried with it."),
});
const base = "/v1/projects/{project}/decoys";
export const decoys = {
  list: get(base, {
    summary: "Decoys of a project",
    access: "decoys.manage",
    quiet: true,
    response: z.object({ items: z.array(Decoy) }),
  }),
  create: post(base, {
    summary: "Plant a credential that opens nothing, and hear about it when somebody tries it",
    access: "decoys.manage",
    status: 201,
    body: z.object({
      name,
      kind: z.enum(decoyKindNames),
      connection: id,
      environment: slug,
      path: z.string().max(1000).default("/"),
      settings: z.record(z.string().max(60), z.unknown()).default({}),
    }),
    response: Decoy,
  }),
  uses: get(`${base}/{decoy}/uses`, {
    summary: "Who tried a decoy, and when",
    access: "decoys.manage",
    quiet: true,
    query: paging,
    response: page(DecoyUse),
  }),
  delete: del(`${base}/{decoy}`, {
    summary: "Take a decoy away, here and at the other service",
    access: "decoys.manage",
    response: done,
  }),
};

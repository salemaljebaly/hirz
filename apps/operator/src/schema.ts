import { z } from "zod";

const text = z.string().min(1).max(500);
const signIn = z
  .strictObject({
    machine: z.uuid().optional().describe("The machine identity, when a service account signs in."),
    serviceAccount: text.default("default").describe("A service account of the same namespace."),
    audience: text.optional(),
    clientSecret: text
      .optional()
      .describe("Or the name of a Secret of the same namespace with clientId and clientSecret."),
  })
  .refine(({ machine, clientSecret }) => !machine !== !clientSecret, "Name either a machine or a clientSecret.");
const project = {
  server: z.url().optional().describe("The address of the server, when it is not the one of the operator."),
  project: text,
  signIn,
};
const place = {
  ...project,
  environment: text,
  path: z.string().startsWith("/").default("/"),
};
/** The Secret that is made here, and what happens to those who use it when it changes. */
const made = {
  secret: z.strictObject({
    name: text,
    type: text.default("Opaque"),
    labels: z.record(z.string(), z.string()).default({}),
    annotations: z.record(z.string(), z.string()).default({}),
    /** Keys and templates. Without them every secret becomes a key of the same name. */
    template: z.record(z.string(), z.string()).optional(),
    adopt: z.boolean().default(false).describe("Take over a Secret that somebody else made."),
  }),
  restart: z.enum(["auto", "all", "never"]).default("auto"),
};
export type Made = z.output<z.ZodObject<typeof made>>;
export const PullSpec = z.strictObject({
  ...place,
  ...made,
  whenDeleted: z.enum(["keep", "delete"]).default("keep"),
});
export type PullSpec = z.output<typeof PullSpec>;
export const PushSpec = z.strictObject({
  ...place,
  secret: z.strictObject({ name: text, keys: z.array(text).optional() }),
  deletes: z.boolean().default(false).describe("Also delete there what is gone here, as far as it came from here."),
});
export type PushSpec = z.output<typeof PushSpec>;
export const LeaseSpec = z.strictObject({
  ...project,
  dynamic: text.describe("The name of a dynamic secret."),
  seconds: z.int().min(60).optional().describe("How long one credential lasts. The usual time of the dynamic secret."),
  ...made,
});
export type LeaseSpec = z.output<typeof LeaseSpec>;
export const kinds = {
  hirzsecrets: {
    kind: "HirzSecret",
    singular: "hirzsecret",
    spec: PullSpec,
    about: "Secrets of Hirz as a Secret of the cluster",
  },
  hirzpushes: {
    kind: "HirzPush",
    singular: "hirzpush",
    spec: PushSpec,
    about: "A Secret of the cluster, sent to Hirz",
  },
  hirzleases: {
    kind: "HirzLease",
    singular: "hirzlease",
    spec: LeaseSpec,
    about: "A credential that is made for this namespace, and a new one before it ends",
  },
} as const;

/** Kubernetes takes a part of JSON Schema only. */
function plain(node: any): any {
  if (Array.isArray(node)) return node.map(plain);
  if (!node || typeof node !== "object") return node;
  const { $schema: _, propertyNames: __, additionalProperties, format, pattern, ...rest } = node;
  const next = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [
      key,
      key === "properties"
        ? Object.fromEntries(Object.entries(value as object).map(([name, one]) => [name, plain(one)]))
        : plain(value),
    ]),
  );
  void format;
  void pattern;
  if (additionalProperties && typeof additionalProperties === "object")
    next.additionalProperties = plain(additionalProperties);
  return next;
}
const column = (name: string, jsonPath: string, type = "string") => ({ name, type, jsonPath });
/** The definitions of our kinds, made from the same schemas that the operator reads them with. */
export const definitions = () =>
  Object.entries(kinds).map(([plural, { kind, singular, spec, about }]) => ({
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { name: `${plural}.hirz.dev` },
    spec: {
      group: "hirz.dev",
      scope: "Namespaced",
      names: { kind, plural, singular, listKind: `${kind}List` },
      versions: [
        {
          name: "v1",
          served: true,
          storage: true,
          subresources: { status: {} },
          additionalPrinterColumns: [
            column("Ready", '.status.conditions[?(@.type=="Ready")].status'),
            column("Secret", ".spec.secret.name"),
            column("Why", '.status.conditions[?(@.type=="Ready")].message'),
            column("Age", ".metadata.creationTimestamp", "date"),
          ],
          schema: {
            openAPIV3Schema: {
              type: "object",
              description: about,
              required: ["spec"],
              properties: {
                spec: plain(z.toJSONSchema(spec, { io: "input" })),
                status: { type: "object", "x-kubernetes-preserve-unknown-fields": true },
              },
            },
          },
        },
      ],
    },
  }));

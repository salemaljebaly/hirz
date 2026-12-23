import { z } from "zod";
import { del, done, flag, get, id, name, patch, post, secret, when } from "./route";

const Instance = z.object({
  id,
  name: z.string().describe("The name of the machine it runs on."),
  version: z.string(),
  address: z.string().nullable(),
  online: z.boolean(),
  connectedAt: when,
  seenAt: when,
});
export const Gateway = z.object({
  id,
  name: z.string(),
  hint: z.string().describe("The end of its token."),
  online: z.boolean(),
  offlineSince: when.nullable(),
  seenAt: when.nullable(),
  instances: z.array(Instance).describe("Several of them stand in for each other."),
  uses: z.number().describe("How many connections go through it."),
  createdAt: when,
});
const WithToken = Gateway.extend({ token: secret(z.string()).describe("Shown once.") });

export const gateways = {
  list: get("/v1/gateways", {
    summary: "Gateways into private networks",
    access: "gateways.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Gateway) }),
  }),
  create: post("/v1/gateways", {
    summary: "Make a gateway. Its token is shown once",
    access: "gateways.manage",
    agent: "never",
    status: 201,
    body: z.object({ name }),
    response: WithToken,
  }),
  update: patch("/v1/gateways/{gateway}", {
    summary: "Rename a gateway",
    access: "gateways.manage",
    agent: "write",
    body: z.object({ name }),
    response: Gateway,
  }),
  newToken: post("/v1/gateways/{gateway}/token", {
    summary: "Give a gateway a new token. What runs with the old one is cut off",
    access: "gateways.manage",
    agent: "never",
    response: WithToken,
  }),
  delete: del("/v1/gateways/{gateway}", {
    summary: "Forget a gateway. Refused while a connection goes through it",
    access: "gateways.manage",
    agent: "confirm",
    response: done,
  }),
  hello: post("/v1/gateways/hello", {
    summary: "A running gateway says that it is there, and learns where its relay is",
    access: "public",
    quiet: true,
    body: z.object({
      token: secret(z.string().max(200)),
      name: z.string().trim().min(1).max(100),
      version: z.string().max(40),
      publicKey: z.base64().length(44).describe("The X25519 key that it proves itself with."),
      connected: flag.describe("Whether the relay holds its call."),
      leaving: flag.describe("It is about to end."),
    }),
    response: z.object({
      instance: id,
      relay: z.string().nullable().describe("The address of the relay. Null is the server itself."),
      ticket: secret(z.string()).describe("Lets it through the relay for an hour."),
      serverKey: z.string().describe("The key that the server proves itself with."),
    }),
  }),
};

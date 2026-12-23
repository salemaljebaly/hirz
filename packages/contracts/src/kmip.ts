import { z } from "zod";
import { del, get, id, main, name, pem, post, secret, when } from "./route";

const Client = z.object({
  id,
  name,
  keys: z.number().describe("How many keys it has made that are still there."),
  expiresAt: when.nullable().describe("When its newest certificate ends."),
  lastUsedAt: when.nullable(),
  lastAddress: z.string().nullable(),
  createdAt: when,
});
const certificate = {
  days: z.number().int().min(1).max(3650).default(1095).describe("How long the certificate is good for."),
  request: pem
    .optional()
    .describe("A request for a certificate (CSR) as PEM, when the private key was made on the other side."),
};
const Issued = Client.extend({
  certificate: z.string(),
  key: secret(z.string()).nullable().describe("Shown now and never again. Empty when you sent a request."),
  authority: z.string().describe("What the client checks this server with."),
  address: z.string().nullable(),
});
const base = "/v1/projects/{project}/kmip-clients";
const one = `${base}/{client}` as const;

/** Databases and storage systems that ask for their keys in the protocol KMIP. */
export const kmip = {
  list: get(base, {
    summary: "Databases and storage systems that get their keys through KMIP",
    access: "keys.read",
    agent: "read",
    quiet: true,
    response: z.object({
      address: z.string().nullable().describe("Where they connect to. Empty when this server does not speak KMIP."),
      authority: z.string().nullable().describe("The certificate that they check this server with."),
      items: z.array(Client),
    }),
  }),
  create: post(base, {
    summary: "Let a database or a storage system keep its keys here",
    access: "keys.manage",
    agent: "never",
    sensitive: true,
    status: 201,
    body: z.object({ name: main(name), ...certificate }),
    response: Issued,
  }),
  renew: post(`${one}/certificates`, {
    summary: "Give a KMIP client a new certificate",
    access: "keys.manage",
    agent: "never",
    sensitive: true,
    body: z.object({ ...certificate, endOthers: z.boolean().default(false).describe("Ends the older ones at once.") }),
    response: Issued,
  }),
  delete: del(one, {
    summary: "Stop answering a KMIP client",
    access: "keys.manage",
    agent: "never",
    response: z.object({ keys: z.number().describe("The keys that it made. They stay in the project.") }),
  }),
};

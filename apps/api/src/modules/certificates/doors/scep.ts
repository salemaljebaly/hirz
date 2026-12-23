import { X509Certificate } from "node:crypto";
import {
  bundleOf,
  fingerprintOf,
  readRequest,
  readScep,
  type ScepHead,
  ScepProblem,
  type ScepQuestion,
  writeScep,
} from "@hirz/certificates";
import { certificateClients } from "@hirz/db";
import { eq } from "drizzle-orm";
import type { Context as Http } from "hono";
import { Refusal } from "../../../core/errors";
import type { Api, Vars } from "../../../core/server";
import { DAY } from "../authorities";
import {
  clientPlace,
  enrol,
  holderOf,
  knowsSecret,
  outcomeFor,
  servedChain,
  tellProblem,
  type Visit,
  visiting,
} from "../clients";
import { authorityHere, newReceiver, renewalAt } from "../issue";
import { authoritiesOf, callerOf, sentenceOf, slowly } from "./shared";

/** What this server can do. Clients take the best that they know, too. */
const abilities = ["AES", "POSTPKIOperation", "Renewal", "SCEPStandard", "SHA-256", "SHA-512"].join("\n");
const receiverPlace = (client: string) => ({ ...clientPlace(client), part: "receiver" });

/** The key that messages of this client are locked to. It follows its authority, and changes long before it ends. */
async function receiverOf({ ctx, client, profile }: Visit) {
  const authority = await authorityHere(ctx, profile);
  const now = { authority: authority.row.id, keyVersion: authority.version.keyVersion };
  const { receiver: last, receiverSealed } = client;
  const good =
    last?.authority === now.authority &&
    last.keyVersion === now.keyVersion &&
    Date.parse(last.endsAt) > Math.min(Date.now() + 30 * DAY, authority.version.endsAt!.getTime() - 1);
  if (good && receiverSealed)
    return {
      certificate: last.certificate,
      key: (await ctx.project.keys(receiverSealed)).open(receiverSealed, receiverPlace(client.id)).toString(),
    };
  const { key, certificate } = await newReceiver(authority, `${profile.name} SCEP`);
  const endsAt = new Date(Math.min(Date.now() + 398 * DAY, authority.version.endsAt!.getTime())).toISOString();
  await ctx.tx
    .update(certificateClients)
    .set({
      receiver: { certificate, ...now, endsAt },
      receiverSealed: (await ctx.project.keys()).seal(key, receiverPlace(client.id)),
    })
    .where(eq(certificateClients.id, client.id));
  return { certificate, key };
}
/** One at a time, so two that ask first do not each get another key. */
const locked = async (visit: Visit) => {
  const [client] = await visit.ctx.tx
    .select()
    .from(certificateClients)
    .where(eq(certificateClients.id, visit.client.id))
    .for("update");
  return receiverOf({ ...visit, client: client! });
};

async function answer(visit: Visit, question: ScepQuestion) {
  const { signer, content, transaction, type } = question;
  const signedWith = new X509Certificate(signer).publicKey;
  if (type === "poll") {
    const got = await outcomeFor(visit, transaction);
    if (got.state === "refused") throw new Refusal("not_allowed", got.problem);
    if (got.state === "done" && !new X509Certificate(got.version.certificate!).publicKey.equals(signedWith))
      throw new Refusal("not_allowed", "This transaction belongs to another key.");
    return got;
  }
  if (type !== "request" && type !== "renew")
    throw new Refusal("invalid_request", "Fetch certificates and lists at the addresses that a certificate names.");
  const holder = await holderOf(visit, signer);
  const { password, key } = readRequest(content);
  // A client without a certificate signs with the key that it asks for.
  if (!holder && !signedWith.equals(key))
    throw new Refusal("not_allowed", "Sign the message with the key of the request, or with your last certificate.");
  const got = await enrol(visit, {
    ...{ request: content, reference: transaction, own: holder?.row },
    knows: knowsSecret(visit, password),
    unseen: ({ certificate, startsAt, endsAt }) =>
      holder
        ? fingerprintOf(certificate!) !== holder.version.fingerprint && startsAt! >= holder.version.startsAt!
        : (renewalAt({ from: startsAt!, until: endsAt! }, 30) ?? endsAt!) > new Date(),
  });
  if (got.state === "refused") throw new Refusal("not_allowed", got.problem);
  return got;
}

/** The Simple Certificate Enrolment Protocol (RFC 8894), which telephones, printers and routers speak. */
export function scepRoutes({ http, services }: Api) {
  const handle = async (c: Http<Vars>) => {
    await slowly(services, c, "scep");
    const client = c.req.param("client")!;
    const { operation, message = "" } = c.req.query();
    const visit = <T>(action: string | undefined, work: (visit: Visit) => Promise<T>) =>
      visiting(services, "scep", client, callerOf(c, action), work);
    if (operation === "GetCACaps") return c.text(abilities);
    if (operation === "GetCACert") {
      const found = await visit(undefined, async (it) => [
        (await locked(it)).certificate,
        ...(await authoritiesOf(it)).all,
      ]);
      return found ? c.body(bundleOf(found), 200, { "content-type": "application/x-x509-ca-ra-cert" }) : c.notFound();
    }
    if (operation !== "PKIOperation") return c.text("This operation is not known here.", 400);

    const bytes =
      c.req.method === "POST"
        ? new Uint8Array(await c.req.arrayBuffer())
        : Buffer.from(message.replaceAll(" ", "+"), "base64");
    const own = await visit(undefined, locked);
    if (!own) return c.notFound();
    const send = (head: ScepHead, reply: Parameters<typeof writeScep>[1]) =>
      c.body(writeScep(head, reply, own), 200, { "content-type": "application/x-pki-message" });
    let head: ScepHead | undefined;
    try {
      const question = readScep(bytes, own);
      head = question;
      const got = await visit("certificates.create", (it) => answer(it, question));
      if (!got) return c.notFound();
      return got.state === "waiting"
        ? send(question, { status: "waiting" })
        : send(question, { status: "done", certificates: servedChain(got.version), cipher: question.cipher });
    } catch (error) {
      const problem = sentenceOf(error);
      if (!problem) throw error;
      head ??= error instanceof ScepProblem ? error.head : undefined;
      // The protocol has no words for a reason.
      await tellProblem(services, client, problem);
      return head ? send(head, { status: "refused", why: "request" }) : c.text(problem, 400);
    }
  };
  for (const path of ["/scep/:client", "/scep/:client/pkiclient.exe"]) http.on(["GET", "POST"], path, handle);
}

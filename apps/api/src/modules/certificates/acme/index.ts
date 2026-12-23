import { createHash, createPublicKey, randomBytes, X509Certificate } from "node:crypto";
import { cleanName, pemOf, type Reason, readRequest, reasons, renewalName, typeOf } from "@hirz/certificates";
import { acmeAccounts, certificateOrders, certificates, certificateVersions, type NameProof, requests } from "@hirz/db";
import { and, eq, sql } from "drizzle-orm";
import type { Context as Http } from "hono";
import type { JWK } from "jose";
import { limit } from "../../../core/limits";
import type { Api, Vars } from "../../../core/server";
import { fulfil, lastOf, type OrderRow, outcomeOf, tellProblem, used, type Visit, visiting } from "../clients";
import { authorityFor, chainParts, planOf, renewalAt, revoke } from "../issue";
import { malformed, missing, Problem, problemOf, typeOf as problemType, unauthorized } from "./problem";
import { prove, type Way, waysFor } from "./prove";
import {
  check,
  checkBinding,
  type Envelope,
  newNonce,
  publicOnly,
  readEnvelope,
  takeNonce,
  thumbprintOf,
} from "./signed";

type Account = typeof acmeAccounts.$inferSelect;
type Reply = { body?: unknown; status?: 200 | 201; place?: string; text?: string; up?: string };
/** One checked message: who sent it, and what is in it. */
type Message = { visit: Visit; account?: Account; key: JWK; payload: Record<string, unknown> | undefined };
const DAY = 86_400_000;
const orderDays = 7;
const reasonOf = (code: unknown): Reason => {
  const found = (Object.entries(reasons) as [Reason, number][]).find(([, number]) => number === (code ?? 0));
  if (!found) throw new Problem("badRevocationReason", "This reason is not one that we know.");
  return found[0];
};
const idOf = (name: string) => ({ type: typeOf(name), value: name.replace(/^\*\./, "") });
const stateOf = (order: OrderRow) => {
  if (order.state === "done") return "valid";
  if (order.state === "failed" || order.expiresAt < new Date()) return "invalid";
  if (order.state === "waiting") return "processing";
  const all = order.proofs.map(({ state }) => state);
  if (all.some((state) => state !== "valid" && state !== "pending")) return "invalid";
  return all.every((state) => state === "valid") ? "ready" : "pending";
};

/**
 * Certificates for programs that speak ACME (RFC 8555), such as certbot, Caddy
 * and cert-manager. What may be issued is decided where everything is decided:
 * by the profile. This is only another way to ask.
 */
export function acmeRoutes({ http, services }: Api) {
  const { settings } = services;
  const base = (client: string) => `${settings.HIRZ_URL}/acme/${client}`;
  const caller = (c: Http<Vars>, action?: string) => {
    const client = c.req.header("user-agent")?.slice(0, 200) ?? null;
    return { ip: c.get("info").ip, client, ...(action && { action }) };
  };
  const finish = (client: string, response: Response) => {
    response.headers.set("replay-nonce", newNonce(settings, client));
    response.headers.set("cache-control", "no-store");
    response.headers.append("link", `<${base(client)}/directory>;rel="index"`);
    return response;
  };
  const refuse = (c: Http<Vars>, problem: Problem) =>
    c.body(JSON.stringify(problem.body), problem.status, { "content-type": "application/problem+json" });

  http.get("/acme/:client/directory", async (c) => {
    const { client } = c.req.param();
    const found = await visiting(services, "acme", client, caller(c), async ({ client: row }) => row);
    if (!found) return c.notFound();
    const at = base(client);
    return c.json({
      newNonce: `${at}/new-nonce`,
      newAccount: `${at}/new-account`,
      newOrder: `${at}/new-order`,
      revokeCert: `${at}/revoke`,
      keyChange: `${at}/key-change`,
      renewalInfo: `${at}/renewal-info`,
      meta: { website: settings.HIRZ_URL, externalAccountRequired: !found.settings.open },
    });
  });
  http.on(["GET", "HEAD"], "/acme/:client/new-nonce", (c) =>
    finish(c.req.param("client"), c.body(null, c.req.method === "HEAD" ? 200 : 204)),
  );
  http.get("/acme/:client/renewal-info/:name", async (c) => {
    const { client, name } = c.req.param();
    await limit(services.system, `acme/${c.get("info").ip}`, 1200, 60);
    const found = await visiting(services, "acme", client, caller(c), (visit) => renewalInfo(visit, name));
    c.header("retry-after", "21600");
    return found ? c.json(found) : refuse(c, missing("The certificate"));
  });

  /** Everything else is a signed message. The nonce counts as used even when the rest of the message is refused. */
  const read = async (c: Http<Vars>, client: string) => {
    const type = c.req.header("content-type")?.split(";")[0]?.trim();
    if (type !== "application/jose+json")
      throw new Problem("malformed", "Send the body as application/jose+json.", 415);
    const message = readEnvelope(await c.req.json().catch(() => undefined));
    const { head } = message;
    const problem = await visiting(services, "acme", client, caller(c), ({ ctx }) =>
      takeNonce(ctx.tx, settings, ctx.org.id, client, head.nonce).then(
        () => null,
        (error) => error as unknown,
      ),
    );
    if (problem === undefined) throw missing("The program");
    if (problem) throw problem;
    if (head.url !== settings.HIRZ_URL + c.req.path) throw unauthorized("The message was signed for another address.");
    return message;
  };
  const opened = async (visit: Visit, message: ReturnType<typeof readEnvelope>, ownKey: boolean): Promise<Message> => {
    const { tx } = visit.ctx;
    const { jwk, kid } = message.head;
    if (jwk && !ownKey) throw malformed("Sign this with the key of your account, and name it with `kid`.");
    const [account] = kid
      ? await tx
          .select()
          .from(acmeAccounts)
          .where(
            and(
              eq(acmeAccounts.clientId, visit.client.id),
              sql`${acmeAccounts.id}::text = ${kid.replace(`${base(visit.client.id)}/account/`, "")}`,
            ),
          )
      : [];
    if (kid && !account) throw new Problem("accountDoesNotExist", "This account is not known here.");
    const key = account ? (account.key as JWK) : publicOnly(jwk!);
    const bytes = await check(message, key);
    if (account && account.state !== "valid") throw unauthorized("This account is closed.");
    let payload: Message["payload"];
    try {
      payload = bytes.length ? JSON.parse(bytes.toString()) : undefined;
    } catch {
      throw malformed("The payload is not JSON.");
    }
    return { visit, ...(account && { account }), key, payload };
  };

  type Work = (message: Message & { account: Account }, rest: string[]) => Promise<Reply>;
  const works: Record<string, { action?: string; work: Work }> = {
    account: { work: changeAccount },
    "new-order": { work: newOrder },
    order: { work: async (message, rest) => ({ body: await showOrder(message, await orderOf(message, rest)) }) },
    authz: { work: authorization },
    finalize: { action: "certificates.create", work: finalize },
    certificate: { work: download },
  };

  http.post("/acme/:client/:what{.+}", async (c) => {
    const { client, what } = c.req.param();
    const [name = "", ...rest] = what.split("/");
    let response: Response;
    try {
      await limit(services.system, `acme/${c.get("info").ip}`, 1200, 60);
      const message = await read(c, client);
      const reply = await answer(c, client, name, rest, message);
      if (reply.place) c.header("location", reply.place);
      if (reply.up) c.header("link", `<${reply.up}>;rel="up"`, { append: true });
      response =
        reply.text !== undefined
          ? c.body(reply.text, 200, { "content-type": "application/pem-certificate-chain" })
          : c.json(reply.body ?? {}, reply.status ?? 200);
    } catch (error) {
      const problem = problemOf(error);
      if (!problem) services.log.error("An ACME message could not be answered", { client, error });
      // A nonce that is too old is part of the protocol, and the program just asks again.
      if (problem && problem.kind !== "badNonce") await tellProblem(services, client, problem.message);
      response = refuse(c, problem ?? new Problem("serverInternal", "Something went wrong on this server.", 500));
    }
    return finish(client, response);
  });
  const inside = async <T>(c: Http<Vars>, client: string, action: string | undefined, work: (v: Visit) => Promise<T>) =>
    (await visiting(services, "acme", client, caller(c, action), work)) as T;

  async function answer(
    c: Http<Vars>,
    client: string,
    name: string,
    rest: string[],
    message: ReturnType<typeof readEnvelope>,
  ): Promise<Reply> {
    if (name === "new-account")
      return inside(c, client, undefined, async (visit) => register(await opened(visit, message, true)));
    if (name === "revoke")
      return inside(c, client, "certificates.revoke", async (visit) => takeBack(await opened(visit, message, true)));
    if (name === "key-change")
      return inside(c, client, undefined, async (visit) =>
        changeKey(await opened(visit, message, false), `${base(client)}/key-change`),
      );
    if (name === "challenge") {
      // Proving takes seconds, and nothing is held in the database for that long.
      const own = await inside(c, client, undefined, async (visit) => {
        const read = await opened(visit, message, false);
        return beginProof(read as Message & { account: Account }, rest);
      });
      if (!own.way) return own.reply;
      const proof = await prove(services, own.proof, own.way, own.thumbprint);
      return inside(c, client, undefined, async (visit) => endProof(visit, own, proof));
    }
    const it = Object.hasOwn(works, name) ? works[name]! : undefined;
    if (!it) throw missing("This address");
    return inside(c, client, it.action, async (visit) => {
      const read = await opened(visit, message, false);
      return it.work(read as Message & { account: Account }, rest);
    });
  }

  // ---- Accounts ----

  const showAccount = (account: Account) => ({
    status: account.state,
    contact: account.contact,
    orders: `${base(account.clientId)}/account/${account.id}/orders`,
  });
  const contactsIn = (given: unknown) => {
    if (given === undefined) return;
    if (!Array.isArray(given) || given.length > 10) throw malformed("The contacts have to be a list.");
    for (const one of given)
      if (typeof one !== "string" || !/^mailto:[^\s?,]{3,250}$/.test(one))
        throw new Problem("invalidContact", "A contact is a mail address, such as mailto:ops@example.com.");
    return given as string[];
  };
  async function register({ visit, account: known, key, payload = {} }: Message): Promise<Reply> {
    if (known) throw malformed("Send the key itself (`jwk`) to register.");
    const { ctx, client, secret } = visit;
    const thumbprint = await thumbprintOf(key);
    const place = (id: string) => `${base(client.id)}/account/${id}`;
    const [own] = await ctx.tx
      .select()
      .from(acmeAccounts)
      .where(and(eq(acmeAccounts.clientId, client.id), eq(acmeAccounts.thumbprint, thumbprint)));
    if (own) {
      if (own.state !== "valid") throw unauthorized("This account is closed.");
      return { body: showAccount(own), place: place(own.id) };
    }
    if (payload.onlyReturnExisting) throw new Problem("accountDoesNotExist", "This key is not registered here.");
    if (payload.externalAccountBinding)
      await checkBinding(payload.externalAccountBinding, {
        ...{ kid: client.id, secret, key },
        url: `${base(client.id)}/new-account`,
      });
    else if (!client.settings.open)
      throw new Problem(
        "externalAccountRequired",
        "Registering needs the key id and the key (EAB) that were shown when this program was added.",
        403,
      );
    const [row] = await ctx.tx
      .insert(acmeAccounts)
      .values({
        ...{ orgId: ctx.org.id, clientId: client.id, thumbprint, key: key as Record<string, unknown> },
        contact: contactsIn(payload.contact) ?? [],
      })
      .onConflictDoUpdate({ target: [acmeAccounts.clientId, acmeAccounts.thumbprint], set: { thumbprint } })
      .returning();
    await used(ctx.tx, client);
    return { body: showAccount(row!), status: 201, place: place(row!.id) };
  }
  async function changeAccount({ visit, account, payload }: Message & { account: Account }, [id, list]: string[]) {
    if (id !== account.id) throw unauthorized("This is another account.");
    const { tx } = visit.ctx;
    if (list === "orders") {
      const rows = await tx
        .select({ id: certificateOrders.id })
        .from(certificateOrders)
        .where(and(eq(certificateOrders.accountId, account.id), sql`${certificateOrders.expiresAt} > now()`))
        .limit(500);
      return { body: { orders: rows.map((row) => `${base(account.clientId)}/order/${row.id}`) } };
    }
    const contact = contactsIn(payload?.contact);
    const closing = payload?.status === "deactivated";
    if (!contact && !closing) return { body: showAccount(account) };
    const [next] = await tx
      .update(acmeAccounts)
      .set({ ...(contact && { contact }), ...(closing && { state: "deactivated" }) })
      .where(eq(acmeAccounts.id, account.id))
      .returning();
    return { body: showAccount(next!) };
  }
  async function changeKey({ visit, account, key, payload }: Message, url: string): Promise<Reply> {
    const inner = readEnvelope(payload as unknown as Envelope);
    if (!inner.head.jwk) throw malformed("The inner message needs the new key in `jwk`.");
    if (inner.head.url !== url) throw malformed("The inner message was signed for another address.");
    const next = publicOnly(inner.head.jwk);
    const said = JSON.parse((await check(inner, next)).toString()) as { account?: string; oldKey?: JWK };
    if (said.account !== `${base(visit.client.id)}/account/${account!.id}`)
      throw malformed("The inner message is about another account.");
    if (!said.oldKey || (await thumbprintOf(publicOnly(said.oldKey))) !== (await thumbprintOf(key)))
      throw malformed("The old key is another one.");
    const thumbprint = await thumbprintOf(next);
    const [taken] = await visit.ctx.tx
      .select()
      .from(acmeAccounts)
      .where(and(eq(acmeAccounts.clientId, visit.client.id), eq(acmeAccounts.thumbprint, thumbprint)));
    if (taken) throw new Problem("malformed", "Another account has this key already.", 409);
    const [row] = await visit.ctx.tx
      .update(acmeAccounts)
      .set({ thumbprint, key: next as Record<string, unknown> })
      .where(eq(acmeAccounts.id, account!.id))
      .returning();
    return { body: showAccount(row!) };
  }

  // ---- Orders ----

  async function newOrder({ visit, account, payload = {} }: Message & { account: Account }): Promise<Reply> {
    const { ctx, client, profile } = visit;
    const given = payload.identifiers;
    if (!Array.isArray(given) || !given.length || given.length > 100)
      throw malformed("An order needs between 1 and 100 names.");
    if (payload.notBefore !== undefined || payload.notAfter !== undefined)
      throw malformed("How long a certificate is good for is set by the rule here. Leave out notBefore and notAfter.");
    const names = given.map((one: { type?: unknown; value?: unknown }) => {
      const value = typeof one?.value === "string" ? cleanName(one.value) : undefined;
      if (one?.type !== "dns" && one?.type !== "ip")
        throw new Problem("unsupportedIdentifier", "Only names of the types dns and ip work here.");
      if (!value || typeOf(value) !== one.type)
        throw new Problem("rejectedIdentifier", `${String(one.value).slice(0, 100)} is not a name of this type.`);
      return value;
    });
    const all = [...new Set(names)];
    // What the rule refuses is told now, before anybody proves anything.
    const authority = await authorityFor(ctx, profile);
    try {
      planOf(profile, authority, { names: all, via: "acme" });
    } catch (error) {
      const problem = problemOf(error, "rejectedIdentifier");
      throw problem ?? error;
    }
    const replaces = typeof payload.replaces === "string" ? payload.replaces.slice(0, 200) : null;
    const token = () => randomBytes(32).toString("base64url");
    const at = new Date().toISOString();
    const proofs = all.map(
      (name): NameProof => ({
        ...{ name, token: token(), state: "pending" },
        ...(!client.settings.prove && { state: "valid", way: waysFor(name)[0]!, at }),
      }),
    );
    const [order] = await ctx.tx
      .insert(certificateOrders)
      .values({
        ...{ orgId: ctx.org.id, clientId: client.id, accountId: account.id, names: all, proofs, replaces },
        ...{ state: "open", expiresAt: new Date(Date.now() + orderDays * DAY) },
      })
      .returning();
    await used(ctx.tx, client);
    return {
      ...{ status: 201, place: `${base(client.id)}/order/${order!.id}` },
      body: await showOrder({ visit, account }, order!),
    };
  }
  async function orderOf({ visit, account }: Pick<Message, "visit" | "account">, [id]: string[], lock = false) {
    const query = visit.ctx.tx
      .select()
      .from(certificateOrders)
      .where(and(eq(certificateOrders.accountId, account!.id), sql`${certificateOrders.id}::text = ${id}`));
    const [order] = await (lock ? query.for("update") : query);
    if (!order) throw missing("The order");
    if (order.state === "done") {
      const now = await outcomeOf(visit, order);
      if (now.state === "waiting") return { ...order, state: "waiting" as const };
      return now.state === "done" ? order : { ...order, state: "failed" as const, problem: now.problem };
    }
    if (order.state !== "waiting") return order;
    const [request] = await visit.ctx.tx
      .select({ status: requests.status })
      .from(requests)
      .where(eq(requests.id, order.requestId!));
    if (request?.status === "open") return order;
    return { ...order, state: "failed" as const, problem: "Nobody said yes to this certificate." };
  }
  async function showOrder({ visit }: Pick<Message, "visit" | "account">, order: OrderRow) {
    const at = base(visit.client.id);
    const status = stateOf(order);
    return {
      status,
      expires: order.expiresAt.toISOString(),
      identifiers: order.names.map((value) => ({ type: typeOf(value), value })),
      authorizations: order.names.map((_, i) => `${at}/authz/${order.id}/${i}`),
      finalize: `${at}/finalize/${order.id}`,
      ...(order.replaces && { replaces: order.replaces }),
      ...(status === "valid" && { certificate: `${at}/certificate/${order.id}` }),
      ...(status === "invalid" && {
        error: {
          type: problemType("unauthorized"),
          detail: order.problem ?? "A name was not proven in time.",
          status: 403,
        },
      }),
    };
  }
  const showChallenge = (client: string, order: OrderRow, index: number, way: Way) => {
    const proof = order.proofs[index]!;
    const chosen = proof.way === way;
    return {
      type: way,
      url: `${base(client)}/challenge/${order.id}/${index}/${way}`,
      token: proof.token,
      status: chosen && proof.state !== "deactivated" ? proof.state : "pending",
      ...(chosen && proof.state === "valid" && { validated: proof.at }),
      ...(chosen &&
        proof.problem && { error: { type: problemType("unauthorized"), detail: proof.problem, status: 403 } }),
    };
  };
  const proofAt = (order: OrderRow, index: string | undefined) => {
    const proof = /^\d{1,3}$/.test(index ?? "") ? order.proofs[Number(index)] : undefined;
    if (!proof) throw missing("The authorization");
    return { proof, at: Number(index) };
  };
  async function authorization(message: Message & { account: Account }, [id, index]: string[]): Promise<Reply> {
    const { visit, payload } = message;
    let order = await orderOf(message, [id!], payload !== undefined);
    const { proof, at } = proofAt(order, index);
    if (payload?.status === "deactivated") {
      const proofs = order.proofs.with(at, { ...proof, state: "deactivated" });
      [order] = (await visit.ctx.tx
        .update(certificateOrders)
        .set({ proofs })
        .where(eq(certificateOrders.id, order.id))
        .returning()) as [OrderRow];
    }
    const now = order.proofs[at]!;
    // Once it is decided, only the way that decided it counts.
    const shown = waysFor(now.name).filter((way) => now.state === "pending" || !now.way || now.way === way);
    const expired = now.state === "pending" && order.expiresAt < new Date();
    return {
      body: {
        identifier: idOf(now.name),
        status: expired ? "expired" : now.state,
        expires: order.expiresAt.toISOString(),
        ...(now.name.startsWith("*.") && { wildcard: true }),
        challenges: shown.map((way) => showChallenge(visit.client.id, order, at, way)),
      },
    };
  }

  const upOf = (order: OrderRow, at: number) => `${base(order.clientId)}/authz/${order.id}/${at}`;
  type Begun = { order: OrderRow; at: number; proof: NameProof; thumbprint: string; way?: Way; reply: Reply };
  async function beginProof(message: Message & { account: Account }, rest: string[]): Promise<Begun> {
    const { visit, account, payload } = message;
    const [id, index, way] = rest;
    const order = await orderOf(message, [id!]);
    const { proof, at } = proofAt(order, index);
    if (!waysFor(proof.name).includes(way as Way)) throw missing("The challenge");
    const reply = { body: showChallenge(visit.client.id, order, at, way as Way), up: upOf(order, at) };
    const begins = payload !== undefined && proof.state === "pending" && stateOf(order) === "pending";
    return { order, at, proof, thumbprint: account.thumbprint, reply, ...(begins && { way: way as Way }) };
  }
  async function endProof({ ctx, client }: Visit, { order, at, way }: Begun, proof: NameProof): Promise<Reply> {
    const [now] = await ctx.tx.select().from(certificateOrders).where(eq(certificateOrders.id, order.id)).for("update");
    if (!now) throw missing("The order");
    let next = now;
    if (now.proofs[at]!.state === "pending")
      [next] = (await ctx.tx
        .update(certificateOrders)
        .set({ proofs: now.proofs.with(at, proof), ...(proof.problem && { problem: proof.problem }) })
        .where(eq(certificateOrders.id, order.id))
        .returning()) as [OrderRow];
    return { body: showChallenge(client.id, next, at, way!), up: upOf(order, at) };
  }

  async function finalize(message: Message & { account: Account }, rest: string[]): Promise<Reply> {
    const { visit, payload } = message;
    const order = await orderOf(message, rest, true);
    if (stateOf(order) !== "ready") throw new Problem("orderNotReady", `The order is ${stateOf(order)}.`, 403);
    if (typeof payload?.csr !== "string") throw new Problem("badCSR", "The request (CSR) is missing.");
    const request = pemOf("CERTIFICATE REQUEST", Buffer.from(payload.csr, "base64url"));
    let next: OrderRow;
    try {
      const { names, subject, key } = readRequest(request);
      const host = subject.commonName && cleanName(subject.commonName);
      const all = new Set([...names.map((name) => cleanName(name) ?? name), ...(host ? [host] : [])]);
      if (
        all.size !== order.names.length ||
        order.names.some((name) => !all.has(name)) ||
        (subject.commonName && !host)
      )
        throw new Problem("badCSR", "The request (CSR) is for other names than the order.");
      if (createPublicKey({ key: message.key as never, format: "jwk" }).equals(key))
        throw new Problem("badCSR", "The certificate needs another key than the account.");
      const before = await lastOf(visit, order.names, { account: order.accountId! });
      next = await fulfil(visit, order, { request }, before);
    } catch (error) {
      throw problemOf(error, "badCSR") ?? error;
    }
    const [id] = rest;
    return {
      place: `${base(visit.client.id)}/order/${order.id}`,
      body: await showOrder(message, next.state === "done" ? await orderOf(message, [id!]) : next),
    };
  }
  async function download(message: Message & { account: Account }, rest: string[]): Promise<Reply> {
    const order = await orderOf(message, rest);
    const [version] = order.certificateId
      ? await message.visit.ctx.tx
          .select()
          .from(certificateVersions)
          .where(
            and(
              eq(certificateVersions.certificateId, order.certificateId),
              eq(certificateVersions.version, order.version!),
            ),
          )
      : [];
    if (!version?.certificate) throw missing("The certificate");
    return { text: version.certificate + chainParts(version.chain).chain };
  }

  // ---- What comes after ----

  const versionBy = async ({ ctx, client }: Visit, which: ReturnType<typeof eq>) => {
    const [found] = await ctx.tx
      .select({ version: certificateVersions, row: certificates, accountId: certificateOrders.accountId })
      .from(certificateOrders)
      .innerJoin(certificates, eq(certificates.id, certificateOrders.certificateId))
      .innerJoin(
        certificateVersions,
        and(
          eq(certificateVersions.certificateId, certificates.id),
          eq(certificateVersions.version, certificateOrders.version),
        ),
      )
      .where(and(eq(certificateOrders.clientId, client.id), which));
    return found;
  };
  async function takeBack({ visit, account, key, payload }: Message): Promise<Reply> {
    if (typeof payload?.certificate !== "string") throw malformed("The certificate is missing.");
    const bytes = Buffer.from(payload.certificate, "base64url");
    const reason = reasonOf(payload.reason);
    const fingerprint = createHash("sha256").update(bytes).digest("hex").toUpperCase().match(/../g)!.join(":");
    const found = await versionBy(visit, eq(certificateVersions.fingerprint, fingerprint));
    if (!found) throw missing("The certificate");
    // Whoever has the key of the certificate may always say that it is not safe any more.
    const own = account
      ? account.id === found.accountId
      : createPublicKey({ key: key as never, format: "jwk" }).equals(new X509Certificate(bytes).publicKey);
    if (!own) throw unauthorized("Only the account that ordered it, or whoever has its key, can take it back.");
    if (found.version.revokedAt) throw new Problem("alreadyRevoked", "It was taken back before.");
    await revoke(visit.ctx, found.row, reason, found.version.version);
    return {};
  }
  /** When the client should come again. For one that was taken back: at once. */
  async function renewalInfo(visit: Visit, name: string) {
    const serial = Buffer.from(name.split(".")[1] ?? "", "base64url").toString("hex");
    const found = serial && (await versionBy(visit, eq(certificateVersions.serial, serial)));
    if (!found || renewalName(found.version.certificate!) !== name) return;
    const { startsAt, endsAt, revokedAt } = found.version;
    const at = revokedAt
      ? new Date(Date.now() - 2 * DAY)
      : renewalAt({ from: startsAt!, until: endsAt! }, visit.profile.renewDays ?? 30)!;
    const until = new Date(at.getTime() + Math.min(DAY, (endsAt!.getTime() - at.getTime()) / 3));
    return { suggestedWindow: { start: at.toISOString(), end: until.toISOString() } };
  }
}

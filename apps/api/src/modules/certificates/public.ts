import {
  answerQuestion,
  bytesOf,
  noAnswer,
  type Question,
  type Revoked,
  readQuestion,
  serialsOf,
} from "@hirz/certificates";
import { authorityVersions, certificateAuthorities, certificateVersions, type Transaction } from "@hirz/db";
import { and, eq, inArray } from "drizzle-orm";
import type { Context as Http } from "hono";
import { isUuid } from "../../core/access";
import { asSystem } from "../../core/as-system";
import type { Context } from "../../core/context";
import { limit } from "../../core/limits";
import type { Api, Vars } from "../../core/server";
import { openAuthority, signerOf, writeList } from "./authorities";

const type = {
  certificate: "application/pkix-cert",
  list: "application/pkix-crl",
  question: "application/ocsp-response",
};
/** Whoever asks again within this time gets the answer from their own memory. */
const answerMinutes = 10;

/** What everybody may fetch without signing in, because their programs do it while they check a certificate. */
export function publicRoutes({ http, services }: Api) {
  const who = { id: "certificates", name: "Certificate authorities", client: "public" };
  const inside = async <T>(authority: string, work: (ctx: Context) => Promise<T>) => {
    if (!isUuid(authority)) return;
    const [row] = await services.system
      .select({ orgId: certificateAuthorities.orgId, projectId: certificateAuthorities.projectId })
      .from(certificateAuthorities)
      .where(eq(certificateAuthorities.id, authority));
    return row && asSystem(services, row, who, work);
  };
  const place = (c: Http) => ({ authority: c.req.param("authority")!, key: Number(c.req.param("key")) || 0 });
  const file = (c: Http, kind: keyof typeof type, bytes: Uint8Array, seconds: number) => {
    c.header("cache-control", `public, max-age=${seconds}`);
    return c.body(new Uint8Array(bytes), 200, { "content-type": type[kind] });
  };

  http.get("/pki/:authority/:key/ca.cer", async (c) => {
    const { authority, key } = place(c);
    const signer = await inside(authority, ({ tx }) => signerOf(tx, authority, key));
    return signer ? file(c, "certificate", bytesOf(signer.certificate), 3600) : c.notFound();
  });
  http.get("/pki/:authority/:key/ca.pem", async (c) => {
    const { authority, key } = place(c);
    const signer = await inside(authority, ({ tx }) => signerOf(tx, authority, key));
    return signer ? c.text(signer.certificate + signer.chain) : c.notFound();
  });
  http.get("/pki/:authority/:key/revoked.crl", async (c) => {
    const { authority, key } = place(c);
    const list = await inside(authority, async (ctx) => {
      const signer = await signerOf(ctx.tx, authority, key);
      // The worker writes a new one long before. If it stands still, nobody has to live with an old list.
      if (!signer || (signer.list && signer.listEndsAt! > new Date())) return signer?.list;
      await writeList(ctx, authority, key);
      return (await signerOf(ctx.tx, authority, key))?.list;
    });
    return list ? file(c, "list", list, 60) : c.notFound();
  });

  const answer = async (c: Http<Vars>, bytes: Uint8Array) => {
    const { authority, key } = place(c);
    await limit(services.system, `ocsp/${c.get("info").ip}`, 6000, 60);
    let question: Question;
    try {
      question = readQuestion(bytes);
    } catch {
      return file(c, "question", noAnswer.malformed, 0);
    }
    const signed = await inside(authority, async (ctx) => {
      const signer = await signerOf(ctx.tx, authority, key);
      if (!signer) return;
      const known = await statusOf(ctx.tx, authority, key, serialsOf(question));
      const until = new Date(Date.now() + answerMinutes * 60_000);
      return answerQuestion(await openAuthority(ctx, signer), question, (serial) => known.get(serial), until);
    });
    return signed ? file(c, "question", signed, 60) : c.notFound();
  };
  http.post("/pki/:authority/:key/ocsp", async (c) => answer(c, new Uint8Array(await c.req.arrayBuffer())));
  // Short questions come in the address, so what stands in between can keep the answer.
  http.get("/pki/:authority/:key/ocsp/:question{.+}", async (c) =>
    // Some programs write its signs twice over.
    answer(c, Buffer.from(c.req.param("question").replace(/%2b/gi, "+").replace(/%2f/gi, "/"), "base64")),
  );
}

/** Of certificates and of the authorities below. A number that is missing was never signed here. */
async function statusOf(tx: Transaction, authority: string, key: number, serials: string[]) {
  const facts = <T extends typeof certificateVersions | typeof authorityVersions>(table: T) => ({
    serial: table.serial,
    at: table.revokedAt,
    reason: table.reason,
  });
  const rows = [
    ...(await tx
      .select(facts(certificateVersions))
      .from(certificateVersions)
      .where(
        and(
          eq(certificateVersions.authorityId, authority),
          eq(certificateVersions.keyVersion, key),
          inArray(certificateVersions.serial, serials),
        ),
      )),
    ...(await tx
      .select(facts(authorityVersions))
      .from(authorityVersions)
      .where(
        and(
          eq(authorityVersions.issuerId, authority),
          eq(authorityVersions.issuerKeyVersion, key),
          inArray(authorityVersions.serial, serials),
        ),
      )),
  ];
  return new Map(rows.map((row) => [row.serial!, row.at ? (row as Revoked) : ("good" as const)]));
}

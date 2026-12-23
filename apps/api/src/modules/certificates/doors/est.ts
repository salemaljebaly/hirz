import { randomBytes } from "node:crypto";
import { bundleOf, bytesOf } from "@hirz/certificates";
import { sha256 } from "@hirz/crypto";
import type { Context as Http } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Refusal } from "../../../core/errors";
import type { Api, Vars } from "../../../core/server";
import { enrol, knowsSecret, tellProblem, visiting } from "../clients";
import { certificatePlace } from "../issue";
import { authoritiesOf, callerOf, passwordOf, sentenceOf, slowly } from "./shared";

const lines = (bytes: Uint8Array) => `${Buffer.from(bytes).toString("base64").replace(/.{76}/g, "$&\r\n")}\r\n`;
const certificateType = "application/pkcs7-mime; smime-type=certs-only";
const encoding = { "content-transfer-encoding": "base64" };
type Answer = { status: 200 | 202; body: string; type?: string; headers?: Record<string, string> };

/** Enrolment over Secure Transport (RFC 7030), which routers, telephones and controllers speak. */
export function estRoutes({ http, services }: Api) {
  const at = "/.well-known/est/:client";
  http.get(`${at}/cacerts`, async (c) => {
    await slowly(services, c, "est");
    const found = await visiting(services, "est", c.req.param("client"), callerOf(c), authoritiesOf);
    if (!found) return c.notFound();
    return c.body(lines(bundleOf(found.all)), 200, { "content-type": certificateType, ...encoding });
  });
  // There is nothing special that a request has to have.
  http.get(`${at}/csrattrs`, (c) => c.body(null, 204));

  const enrolment = (makeKey: boolean) => async (c: Http<Vars>) => {
    await slowly(services, c, "est");
    const given = await c.req.text();
    const work = visiting(
      services,
      "est",
      c.req.param("client")!,
      callerOf(c, "certificates.create"),
      async (visit): Promise<Answer> => {
        if (!knowsSecret(visit, passwordOf(c))) throw new Refusal("not_signed_in", "The password is wrong.");
        const request = bytesOf(given);
        const asked = { request, reference: sha256(Buffer.from(request)), knows: true, makeKey };
        const got = await enrol(visit, asked);
        if (got.state === "waiting") return { status: 202, body: "", headers: { "retry-after": "60" } };
        if (got.state === "refused") throw new Refusal("not_allowed", got.problem);
        const certificates = lines(bundleOf([got.version.certificate!]));
        if (!makeKey) return { status: 200, body: certificates, type: certificateType, headers: encoding };
        const { sealed, certificateId, version } = got.version;
        const key = (await visit.ctx.project.keys(sealed!)).open(sealed!, certificatePlace(certificateId, version));
        const boundary = randomBytes(12).toString("hex");
        const part = (type: string, body: string) =>
          `--${boundary}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}`;
        const body = `${part("application/pkcs8", lines(bytesOf(key.toString())))}${part(certificateType, certificates)}--${boundary}--\r\n`;
        return { status: 200, body, type: `multipart/mixed; boundary=${boundary}` };
      },
    );
    let answer: Answer | undefined;
    try {
      answer = await work;
    } catch (error) {
      const problem = sentenceOf(error);
      if (!problem) throw error;
      await tellProblem(services, c.req.param("client")!, problem);
      const status = error instanceof Refusal ? error.status : 400;
      if (status === 401) c.header("www-authenticate", 'Basic realm="certificates"');
      return c.text(problem, status as ContentfulStatusCode);
    }
    if (!answer) return c.notFound();
    const type = answer.type ?? "text/plain; charset=utf-8";
    return c.body(answer.body, answer.status, { "content-type": type, "cache-control": "no-store", ...answer.headers });
  };
  http.post(`${at}/simpleenroll`, enrolment(false));
  http.post(`${at}/simplereenroll`, enrolment(false));
  http.post(`${at}/serverkeygen`, enrolment(true));
}

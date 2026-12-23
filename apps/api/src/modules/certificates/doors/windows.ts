import { BadRequest, bundleOf, bytesOf, readSigned, type Usage, usages } from "@hirz/certificates";
import { sha256 } from "@hirz/crypto";
import type { Context as Http } from "hono";
import { Refusal } from "../../../core/errors";
import type { Api, Vars } from "../../../core/server";
import {
  type Enrolled,
  enrol,
  forget,
  holderOf,
  knowsSecret,
  numberOf,
  orderBy,
  outcomeOf,
  servedChain,
  tellProblem,
  type Visit,
  visiting,
} from "../clients";
import { authoritiesOf, callerOf, passwordOf, sentenceOf, slowly } from "./shared";
import { type Envelope, escaped, readEnvelope, spaces, writeEnvelope, writeFault } from "./soap";

const policyAction = `${spaces.policy}/IPolicy/GetPoliciesResponse`;
const enrolAction = `${spaces.enrolment}/RSTRC/wstep`;
const token = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3";
const encoding = `${spaces.security}#base64binary`;
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const nil = (name: string) => `<${name} xsi:nil="true"/>`;
/** Ways to say who you are ([MS-XCEP] 3.1.4.1.3.7). The first is for programs that put the password into HTTP. */
const ways = { http: 1, message: 4 };
/** The rule of this client, the way Windows calls it: a template that every computer may enrol for by itself. */
async function policies({ client, profile, ...visit }: Visit, enrolAt: string) {
  const { all } = await authoritiesOf({ client, profile, ...visit });
  const { days, renewDays, name } = profile;
  const least = profile.keyKinds.some((kind) => kind.startsWith("rsa"))
    ? Math.min(...profile.keyKinds.flatMap((kind) => (kind.startsWith("rsa") ? Number(kind.slice(4)) : [])))
    : 256;
  const lasts = days * 86_400;
  const renews = Math.min((renewDays ?? 30) * 86_400, Math.floor(lasts / 3));
  const uri = (way: number, priority: number) =>
    `<cAURI><clientAuthentication>${way}</clientAuthentication><uri>${escaped(enrolAt)}</uri><priority>${priority}</priority><renewalOnly>false</renewalOnly></cAURI>`;
  const attributes = [
    `<commonName>${escaped(name)}</commonName><policySchema>3</policySchema>`,
    `<certificateValidity><validityPeriodSeconds>${lasts}</validityPeriodSeconds><renewalPeriodSeconds>${renews}</renewalPeriodSeconds></certificateValidity>`,
    "<permission><enroll>true</enroll><autoEnroll>true</autoEnroll></permission>",
    `<privateKeyAttributes><minimalKeyLength>${least}</minimalKeyLength>${nil("keySpec")}${nil("keyUsageProperty")}${nil("permissions")}${nil("algorithmOIDReference")}<cryptoProviders><provider>Microsoft Software Key Storage Provider</provider></cryptoProviders></privateKeyAttributes>`,
    "<revision><majorRevision>1</majorRevision><minorRevision>0</minorRevision></revision>",
    nil("supersededPolicies"),
    // A computer enrols without anybody at the screen, and its name comes from what it tells about itself.
    "<privateKeyFlags>0</privateKeyFlags><subjectNameFlags>402653184</subjectNameFlags><enrollmentFlags>32</enrollmentFlags><generalFlags>64</generalFlags>",
    nil("hashAlgorithmOIDReference") + nil("rARequirements") + nil("keyArchivalAttributes") + nil("extensions"),
  ].join("");
  const oids = (profile.usages as Usage[]).map(
    (usage, i) =>
      `<oID><value>${usages[usage]}</value><group>7</group><oIDReferenceID>${i}</oIDReferenceID><defaultName>${usage}</defaultName></oID>`,
  );
  return (
    `<GetPoliciesResponse xmlns="${spaces.policy}"><response><policyID>{${client.id}}</policyID><policyFriendlyName>${escaped(client.name)}</policyFriendlyName><nextUpdateHours>8</nextUpdateHours>${nil("policiesNotChanged")}` +
    `<policies><policy><policyOIDReference>0</policyOIDReference><cAs><cAReference>0</cAReference></cAs><attributes>${attributes}</attributes></policy></policies></response>` +
    `<cAs><cA><uris>${uri(ways.message, 1)}${uri(ways.http, 2)}</uris><certificate>${base64(bytesOf(all[0]!))}</certificate><enrollPermission>true</enrollPermission><cAReferenceID>0</cAReferenceID></cA></cAs>` +
    `<oIDs>${oids.join("")}</oIDs></GetPoliciesResponse>`
  );
}

/** One wish for a certificate, or the question what became of it. */
async function enrolment(visit: Visit, message: Envelope, knows: boolean): Promise<Enrolled> {
  const type = message.text("trust", "RequestType") ?? "";
  if (type.endsWith("/QueryTokenStatus")) {
    const order = await orderBy(visit, message.text("enrolment", "RequestID") ?? "");
    if (!order || !knows) throw new Refusal("not_found", "This request is not known here.");
    const got = await outcomeOf(visit, order);
    if (got.state === "done") await forget(visit.ctx.tx, order);
    return got;
  }
  const given = message.find("security", "BinarySecurityToken");
  const bytes = Buffer.from(given?.textContent?.replace(/\s/g, "") ?? "", "base64");
  const kind = given?.getAttribute("ValueType") ?? given?.getAttributeNS(spaces.security, "ValueType") ?? "";
  // A renewal is the same request, signed with the last certificate.
  const signed = kind.endsWith("#PKCS7") ? readSigned(bytes) : undefined;
  const request = signed ? Buffer.from(signed.content) : bytes;
  if (!request.length) throw new BadRequest("Send a request for a certificate (PKCS #10).");
  const holder = signed && (await holderOf(visit, signed.signer));
  return enrol(visit, { request, reference: sha256(request), knows, own: holder?.row });
}
function answerOf(got: Enrolled, at: string) {
  if (got.state === "refused") throw new Refusal("not_allowed", got.problem);
  const binary = (type: string, bytes: Uint8Array) =>
    `<BinarySecurityToken xmlns="${spaces.security}" ValueType="${type}" EncodingType="${encoding}">${base64(bytes)}</BinarySecurityToken>`;
  const [words, whole, own] =
    got.state === "waiting"
      ? [
          "Taken Under Submission",
          "",
          `<SecurityTokenReference xmlns="${spaces.security}"><Reference URI="${escaped(at)}"/></SecurityTokenReference>`,
        ]
      : [
          "Issued",
          binary(`${spaces.security}#PKCS7`, bundleOf(servedChain(got.version))),
          binary(token, bytesOf(got.version.certificate!)),
        ];
  return `<RequestSecurityTokenResponseCollection xmlns="${spaces.trust}"><RequestSecurityTokenResponse><TokenType>${token}</TokenType><DispositionMessage xmlns="${spaces.enrolment}" xml:lang="en-US">${words}</DispositionMessage>${whole}<RequestedSecurityToken>${own}</RequestedSecurityToken><RequestID xmlns="${spaces.enrolment}">${numberOf(got.order)}</RequestID></RequestSecurityTokenResponse></RequestSecurityTokenResponseCollection>`;
}

/**
 * The way Windows computers enrol by themselves: they ask for the policy
 * ([MS-XCEP]) and then for a certificate ([MS-WSTEP]). For them this is one
 * more server for certificate enrolment policies.
 */
export function windowsRoutes({ http, services }: Api) {
  const at = (client: string, what: string) => `${services.settings.HIRZ_URL}/windows/${client}/${what}`;
  const answering =
    (
      action: string,
      audit: string | undefined,
      work: (visit: Visit, message: Envelope, knows: boolean) => Promise<string>,
    ) =>
    async (c: Http<Vars>) => {
      const client = c.req.param("client")!;
      const send = (body: string, status: 200 | 401 | 500 = 200) =>
        c.body(body, status, { "content-type": "application/soap+xml; charset=utf-8", "cache-control": "no-store" });
      let id = "";
      try {
        await slowly(services, c, "windows");
        const message = readEnvelope(await c.req.text());
        id = message.id;
        const found = await visiting(services, "windows", client, callerOf(c, audit), async (visit) => {
          const knows = knowsSecret(visit, message.password ?? passwordOf(c));
          return work(visit, message, knows);
        });
        return found === undefined ? c.notFound() : send(writeEnvelope(action, id, found));
      } catch (error) {
        const problem = sentenceOf(error);
        if (problem) await tellProblem(services, client, problem);
        else services.log.error("A computer with Windows got no answer", { client, error });
        if (error instanceof Refusal && error.status === 401) {
          c.header("www-authenticate", 'Basic realm="certificates"');
          return send(writeFault(id, problem!), 401);
        }
        return send(writeFault(id, problem ?? "Something went wrong on this server.", !problem), 500);
      }
    };
  http.post(
    "/windows/:client/policy",
    answering(policyAction, undefined, (visit, _, knows) => {
      if (!knows) throw new Refusal("not_signed_in", "The password is wrong.");
      return policies(visit, at(visit.client.id, "enroll"));
    }),
  );
  http.post(
    "/windows/:client/enroll",
    answering(enrolAction, "certificates.create", async (visit, message, knows) => {
      const renewal = message.find("security", "BinarySecurityToken")?.getAttribute("ValueType")?.endsWith("#PKCS7");
      if (!knows && !renewal) throw new Refusal("not_signed_in", "The password is wrong.");
      return answerOf(await enrolment(visit, message, knows), at(visit.client.id, "enroll"));
    }),
  );
}

import { X509Certificate } from "node:crypto";
import type { Body, contract, MachineKind, MachineSettings } from "@hirz/contracts";
import { ask, ProviderError, soon } from "@hirz/providers";
import { decodeJwt, importX509 } from "jose";
import type { Services } from "../../core/context";
import { askDirectory, listed } from "../../core/directory";
import {
  certificatesIn,
  checkChain,
  checkToken,
  checkWithKeys,
  keysAt,
  keysOfBundle,
  keysOfBundleAt,
  keysOfIssuer,
  needClaims,
  oneOf,
  readHeader,
  wrong,
} from "../../core/proofs";

type Body_ = Body<typeof contract.machines.signIn>;
type Proof<K> = Body_ extends infer P ? (P extends { method: infer M } ? (K extends M ? P : never) : never) : never;
/** `once` names the proof. It is kept until `until`, so it cannot be used a second time. */
export type Proven = { who: string; once?: { proof: string; until: Date; reuse: "never" | "same-address" } };
type Check<K extends MachineKind> = (
  services: Services,
  settings: MachineSettings<K>,
  proof: Proof<K>,
) => Promise<Proven>;

const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
/** The part of a signature that says which headers it covers. Ours has to be among them. */
const covers = (list: string | undefined, separator: string) =>
  (list ?? "").toLowerCase().split(separator).includes("x-hirz-audience");
const minutes = (n: number) => new Date(Date.now() + n * 60_000);
const recent = (at: number) => {
  if (!(Math.abs(Date.now() - at) < 15 * 60_000)) wrong("The signed request is too old.");
};
const tokenProof = (token: string, until: Date, reuse: "never" | "same-address") => ({ proof: token, until, reuse });

const aws: Check<"aws"> = async ({ settings: own, send }, settings, { request }) => {
  const { headers, body } = request;
  if (body !== "Action=GetCallerIdentity&Version=2011-06-15") wrong("Another request than GetCallerIdentity.");
  const authorization = header(headers, "authorization") ?? "";
  const parts =
    /^AWS4-HMAC-SHA256 Credential=[^/,\s]+\/(\d{8})\/([a-z0-9-]{1,40})\/sts\/aws4_request, ?SignedHeaders=([^,\s]+), ?Signature=([0-9a-f]{64})$/.exec(
      authorization,
    );
  if (!parts) return wrong("The request is not signed for AWS STS.");
  const [, , region, signed, signature] = parts;
  if (!covers(signed, ";") || header(headers, "x-hirz-audience") !== own.HIRZ_URL)
    wrong("The request was signed for another server.");
  const date = header(headers, "x-amz-date") ?? "";
  recent(Date.parse(date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z")));
  // The address is ours. Only the headers the signature needs go along.
  const names = [...signed!.split(";"), "x-amz-security-token", "authorization"].filter((name) => name !== "host");
  const text = await ask(
    "AWS",
    () =>
      send(`https://sts.${region}.amazonaws.com/`, {
        method: "POST",
        body: body!,
        headers: Object.fromEntries(
          names.flatMap((name) => [[name, header(headers, name) ?? ""]]).filter(([, v]) => v),
        ),
        signal: soon(),
      }),
    (response) => response.text(),
  );
  const tag = (name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(text)?.[1] ?? "";
  const [arn, account] = [tag("Arn"), tag("Account")];
  const role = /^arn:(aws[a-z-]*):sts::(\d+):assumed-role\/([^/]+)\//.exec(arn);
  const names_ = [arn, ...(role ? [`arn:${role[1]}:iam::${role[2]}:role/${role[3]}`] : [])];
  if (settings.accounts.length && !settings.accounts.includes(account)) wrong("Another AWS account.");
  if (settings.principals.length && !oneOf(settings.principals, names_)) wrong("Another AWS principal.");
  return { who: arn, once: { proof: signature!, until: minutes(30), reuse: settings.reuse } };
};

const gcp: Check<"gcp"> = async ({ settings: own, send }, settings, { token }) => {
  const { iss = "" } = decode(token);
  const audiences = settings.audiences.length ? settings.audiences : [own.HIRZ_URL];
  const byAccount = /^[\w-]+@[\w.-]+\.iam\.gserviceaccount\.com$/.test(iss);
  const { claims, until } = byAccount
    ? await checkToken(
        token,
        keysAt(`https://www.googleapis.com/service_accounts/v1/jwk/${encodeURIComponent(iss)}`, send),
        { issuer: iss, audiences },
      )
    : await checkToken(token, keysAt("https://www.googleapis.com/oauth2/v3/certs", send), {
        issuer: "https://accounts.google.com",
        audiences,
      });
  const email = byAccount ? iss : claims.email_verified ? String(claims.email) : "";
  if (byAccount && claims.sub !== iss) wrong("Signed by one account for another.");
  if (until.getTime() > Date.now() + 61 * 60_000) wrong("The token lives longer than an hour.");
  const place = (claims.google as { compute_engine?: { project_id?: string; zone?: string } })?.compute_engine;
  const project = place?.project_id ?? /@([\w-]+)\.iam\.gserviceaccount\.com$/.exec(email)?.[1] ?? "";
  if (settings.serviceAccounts.length && !oneOf(settings.serviceAccounts, [email])) wrong("Another service account.");
  if (settings.projects.length && !oneOf(settings.projects, [project])) wrong("Another project.");
  if (settings.zones.length && !oneOf(settings.zones, [place?.zone ?? ""])) wrong("Another zone.");
  return { who: email, once: tokenProof(token, until, settings.reuse) };
};

const azure: Check<"azure"> = async ({ send }, { tenant, principals, audiences, reuse }, { token }) => {
  // Azure signs with one of two names, by the version of the token.
  const issuers = [`https://sts.windows.net/${tenant}/`, `https://login.microsoftonline.com/${tenant}/v2.0`];
  const issuer = issuers.find((name) => name === decode(token).iss);
  if (!issuer) return wrong("Another tenant.");
  const { claims, until } = await checkToken(
    token,
    keysAt(`https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`, send),
    { issuer, audiences: audiences.length ? audiences : ["https://management.azure.com/"] },
  );
  const who = String(claims.oid ?? "");
  if (claims.tid !== tenant || !principals.includes(who)) wrong("Another principal.");
  return { who, once: tokenProof(token, until, reuse) };
};

type Review = {
  status?: { authenticated?: boolean; user?: { username?: string }; audiences?: string[]; error?: string };
};
const kubernetes: Check<"kubernetes"> = async ({ send }, settings, { token }) => {
  const { host, ca, reviewer, audiences } = settings;
  const until = new Date((decode(token).exp ?? Date.now() / 1000 + 3600) * 1000);
  const { status } = await ask<Review>("Kubernetes", () =>
    send(`${host.replace(/\/$/, "")}/apis/authentication.k8s.io/v1/tokenreviews`, {
      method: "POST",
      headers: { authorization: `Bearer ${reviewer || token}`, "content-type": "application/json" },
      body: JSON.stringify({
        apiVersion: "authentication.k8s.io/v1",
        kind: "TokenReview",
        spec: { token, ...(audiences.length && { audiences }) },
      }),
      signal: soon(),
      ...(ca && { tls: { ca } }),
    } as RequestInit),
  );
  if (!status?.authenticated) return wrong("The cluster does not know this token.");
  // An old API server answers without looking at the audience, and says so by leaving it out.
  if (audiences.length && !status.audiences?.some((a) => audiences.includes(a))) wrong("Another audience.");
  const [, namespace = "", name = ""] =
    /^system:serviceaccount:([^:]+):([^:]+)$/.exec(status.user?.username ?? "") ?? wrong("Not a service account.");
  if (!oneOf(settings.namespaces, [namespace]) || !oneOf(settings.names, [name])) wrong("Another service account.");
  return { who: `${namespace}/${name}`, once: tokenProof(token, until, settings.reuse) };
};

const oidc: Check<"oidc"> = async ({ send }, settings, { token }) => {
  const { issuer, audiences, subjects, claims: wanted, ca, reuse } = settings;
  if (decode(token).iss !== issuer) wrong("Another issuer.");
  const { claims, until } = await checkToken(token, await keysOfIssuer(issuer, send, ca), { issuer, audiences });
  if (!oneOf(subjects, [claims.sub ?? ""])) wrong("Another subject.");
  needClaims(wanted, claims);
  return { who: claims.sub ?? "", once: tokenProof(token, until, reuse) };
};

const jwt: Check<"jwt"> = async ({ send }, settings, { token }) => {
  const { keys, jwks, issuer, audiences, subjects, reuse } = settings;
  const { claims, until } = jwks
    ? await checkToken(token, keysAt(jwks, send), { issuer, audiences })
    : await checkWithKeys(token, keys, { issuer, audiences });
  if (!oneOf(subjects, [claims.sub ?? ""])) wrong("Another subject.");
  needClaims(settings.claims, claims);
  return { who: claims.sub ?? "", once: tokenProof(token, until, reuse) };
};

const ldap: Check<"ldap"> = async ({ settings: own }, settings, { user, password }) => {
  const found = await askDirectory(own, settings, user, password);
  if (!found) return wrong("The directory does not know this name with this password.");
  for (const [name, patterns] of Object.entries(settings.attributes))
    if (!oneOf(patterns, listed(found.entry[name]))) wrong(`Attribute ${name} does not fit.`);
  return { who: found.dn };
};

/**
 * The certificate travels inside a token that its own key signed for this
 * server. So it works behind any proxy, and no header has to be believed.
 */
const tls: Check<"tls"> = async ({ settings: own }, settings, { token }) => {
  const { x5c, alg } = readHeader(token);
  if (!x5c?.length) return wrong("The token carries no certificate.");
  let chain: X509Certificate[];
  try {
    chain = x5c.map((cert) => new X509Certificate(Buffer.from(cert, "base64")));
  } catch {
    return wrong("The certificate cannot be read.");
  }
  const leaf = checkChain(chain, certificatesIn(settings.ca));
  const key = await importX509(leaf.toString(), alg).catch(() => wrong("The key does not fit the algorithm."));
  const { claims, until } = await checkToken(token, key, { audiences: [own.HIRZ_URL] });
  if (until.getTime() > Date.now() + 11 * 60_000) wrong("The token may live for ten minutes at most.");
  const names = [
    /(?:^|\n)CN=(.+)/.exec(leaf.subject)?.[1],
    ...(leaf.subjectAltName ?? "").split(", ").map((name) => name.replace(/^(DNS|URI|IP Address|email):/, "")),
  ].filter((name): name is string => !!name);
  if (!oneOf(settings.names, names)) wrong("Another name.");
  void claims;
  return { who: names[0] ?? leaf.fingerprint256, once: tokenProof(token, until, "never") };
};

const spiffe: Check<"spiffe"> = async ({ send }, settings, { token }) => {
  const { trustDomain, ids, audiences, bundle, bundleUrl, reuse } = settings;
  const { claims, until } = await checkToken(
    token,
    bundle ? keysOfBundle(bundle) : await keysOfBundleAt(bundleUrl!, send),
    { audiences },
  );
  const who = claims.sub ?? "";
  if (!who.startsWith(`spiffe://${trustDomain}/`)) wrong("Another trust domain.");
  if (!oneOf(ids, [who])) wrong("Another SPIFFE id.");
  return { who, once: tokenProof(token, until, reuse) };
};

const alicloud: Check<"alicloud"> = async ({ settings: own, send }, { principals, reuse }, { request }) => {
  const search = new URL(request.url ?? "", "https://sts.aliyuncs.com/").searchParams;
  if (search.get("Action") !== "GetCallerIdentity") wrong("Another request than GetCallerIdentity.");
  // Every parameter is a part of the signature, so this one cannot be added later.
  if (search.get("HirzAudience") !== own.HIRZ_URL) wrong("The request was signed for another server.");
  recent(Date.parse(search.get("Timestamp") ?? ""));
  search.set("Format", search.get("Format") ?? "JSON");
  const answer = await ask<{ Arn: string }>("Alibaba Cloud", () =>
    send(`https://sts.aliyuncs.com/?${search}`, { signal: soon() }),
  );
  const role = /^acs:ram::(\d+):assumed-role\/([^/]+)\//.exec(answer.Arn);
  if (!oneOf(principals, [answer.Arn, ...(role ? [`acs:ram::${role[1]}:role/${role[2]}`] : [])]))
    wrong("Another principal.");
  return { who: answer.Arn, once: { proof: search.get("Signature")!, until: minutes(30), reuse } };
};

const oci: Check<"oci"> = async ({ settings: own, send }, { tenancy, users, reuse }, { request }) => {
  const url = URL.canParse(request.url ?? "") ? new URL(request.url!) : wrong("There is no address.");
  if (!/^identity\.[a-z0-9-]+\.(oraclecloud\.com|oci\.oraclecloud\.com)$/.test(url.hostname) || url.port || url.search)
    wrong("The request is not for Oracle Cloud identity.");
  const { headers } = request;
  const authorization = header(headers, "authorization") ?? "";
  const part = (name: string) => new RegExp(`(?:^Signature |,)\\s*${name}="([^"]+)"`).exec(authorization)?.[1];
  if (!covers(part("headers"), " ") || header(headers, "x-hirz-audience") !== own.HIRZ_URL)
    wrong("The request was signed for another server.");
  if (!part("headers")!.toLowerCase().split(" ").includes("(request-target)")) wrong("The address is not signed.");
  const [ownTenancy, user] = (part("keyId") ?? "").split("/");
  if (ownTenancy !== tenancy || !user || !users.includes(user)) wrong("Another tenancy or user.");
  if (url.pathname !== `/20160918/users/${user}`) wrong("Another request than for the user itself.");
  const names = part("headers")!
    .toLowerCase()
    .split(" ")
    .filter((name) => name !== "(request-target)" && name !== "host");
  const date = names.includes("x-date") ? "x-date" : names.includes("date") ? "date" : wrong("The date is not signed.");
  recent(Date.parse(header(headers, date) ?? ""));
  const answer = await ask<{ id: string; compartmentId: string }>("Oracle Cloud", () =>
    send(url, {
      headers: Object.fromEntries([...names, "authorization"].map((name) => [name, header(headers, name) ?? ""])),
      signal: soon(),
    }),
  );
  if (answer.id !== user || answer.compartmentId !== tenancy) wrong("Another user.");
  return { who: user!, once: { proof: part("signature") ?? authorization, until: minutes(30), reuse } };
};

function decode(token: string) {
  try {
    return decodeJwt(token);
  } catch {
    return wrong("This is not a token.");
  }
}

const checks = { aws, gcp, azure, kubernetes, oidc, jwt, ldap, tls, spiffe, alicloud, oci };
/** Asks whoever knows. A service that refuses means a wrong proof; one that is down is told apart. */
export async function prove(services: Services, kind: keyof typeof checks, settings: unknown, proof: Body_) {
  try {
    return await (checks[kind] as (...all: unknown[]) => Promise<Proven>)(services, settings, proof);
  } catch (error) {
    if (error instanceof ProviderError && !error.mayPass) return wrong(error.message);
    throw error;
  }
}

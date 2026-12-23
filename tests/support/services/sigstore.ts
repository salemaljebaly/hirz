import { generateKeyPairSync, type KeyPairKeyObjectResult } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fulcioHandler, initializeCA, initializeCTLog, initializeTLog, rekorHandler } from "@sigstore/mock";

/** The log keeps what was signed as hashes. The stand-in would keep the question as it came. */
function kept(asked: string) {
  const { proposedContent, ...rest } = JSON.parse(asked).spec;
  const envelope = JSON.parse(proposedContent.envelope);
  const sha256 = (bytes: string | Buffer) => ({
    algorithm: "sha256",
    value: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  });
  const spec = {
    ...rest,
    envelopeHash: sha256(proposedContent.envelope),
    payloadHash: sha256(Buffer.from(envelope.payload, "base64")),
    signatures: [{ signature: envelope.signatures[0].sig, verifier: proposedContent.verifiers[0] }],
  };
  return JSON.stringify({ apiVersion: "0.0.1", kind: "dsse", spec });
}

/**
 * Sigstore on this machine: an authority that gives a certificate to whoever a
 * token says it is, and a public log. Cosign itself runs against it, and trusts
 * it by the file `trust` in place of the real one that it would download.
 */
export async function sigstore(folder: string) {
  const keys = () => generateKeyPairSync("ec", { namedCurve: "P-256" }) as unknown as KeyPairKeyObjectResult;
  const certificates = await initializeCTLog(keys());
  const authority = await initializeCA(keys(), certificates);
  let log: Awaited<ReturnType<typeof initializeTLog>>;
  const handlers = () => [fulcioHandler(authority), rekorHandler(log)];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const handler = handlers().find(({ path }) => path === new URL(request.url).pathname);
      if (!handler) return new Response(null, { status: 404 });
      let body = await request.text();
      if (handler.path.includes("signingCert")) {
        // The stand-in reads the token in the body. The real one also takes it from the header, where cosign puts it.
        const oidcIdentityToken = request.headers.get("authorization")?.replace("Bearer ", "");
        body = JSON.stringify({ credentials: { oidcIdentityToken }, ...JSON.parse(body) });
      }
      if (handler.path.includes("/log/")) body = kept(body);
      const { statusCode, response, contentType } = await handler.fn(body);
      return new Response(response as string, {
        // The real authority says 200 where the stand-in says 201.
        status: handler.path.includes("signingCert") && statusCode === 201 ? 200 : statusCode,
        headers: {
          "content-type": contentType ?? "text/plain",
          etag: /^\{"(\w{64})"/.exec(String(response))?.[1] ?? "",
        },
      });
    },
  });
  const at = `http://localhost:${server.port}`;
  log = await initializeTLog(at, keys());

  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("base64");
  const validFor = { start: new Date(Date.now() - 60_000).toISOString() };
  const logged = (publicKey: Uint8Array, id = digest(publicKey)) => ({
    baseUrl: at,
    hashAlgorithm: "SHA2_256",
    publicKey: { rawBytes: base64(publicKey), keyDetails: "PKIX_ECDSA_P256_SHA_256", validFor },
    logId: { keyId: id },
  });
  const subject = { organization: "sigstore.mock", commonName: "sigstore" };
  const signed = (certificate: Uint8Array) => ({
    ...{ subject, uri: at, validFor },
    certChain: { certificates: [{ rawBytes: base64(certificate) }] },
  });
  const trust = join(folder, "trusted-root.json");
  writeFileSync(
    trust,
    JSON.stringify({
      mediaType: "application/vnd.dev.sigstore.trustedroot+json;version=0.1",
      tlogs: [logged(log.publicKey)],
      certificateAuthorities: [signed(new Uint8Array(authority.rootCertificate.buffer))],
      ctlogs: [logged(certificates.publicKey)],
    }),
  );
  const service = [{ url: at, majorApiVersion: 1, validFor, operator: "sigstore.mock" }];
  const services = join(folder, "signing-config.json");
  writeFileSync(
    services,
    JSON.stringify({
      mediaType: "application/vnd.dev.sigstore.signingconfig.v0.2+json",
      caUrls: service,
      oidcUrls: service,
      rekorTlogUrls: service,
      rekorTlogConfig: { selector: "ANY" },
    }),
  );
  return { trust, services, stop: () => server.stop(true) };
}

/** What GitHub says about a run of a workflow. Only a stand-in believes this one, as nobody signed it. */
export function runToken(claims: { repository: string; workflow: string; ref: string; sha: string }) {
  const { repository, workflow, ref, sha } = claims;
  const place = `${repository}/${workflow}@${ref}`;
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...{ iss: "https://token.actions.githubusercontent.com", aud: "sigstore", iat: now, exp: now + 600 },
    ...{ sub: `https://github.com/${place}`, repository, ref, sha, event_name: "push" },
    ...{ job_workflow_ref: place, workflow_ref: place, runner_environment: "github-hosted" },
  };
  const text = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  return `${text({ alg: "ES256", typ: "JWT" })}.${text(body)}.${Buffer.alloc(64).toString("base64url")}`;
}

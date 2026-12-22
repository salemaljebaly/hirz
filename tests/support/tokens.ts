import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { exportJWK, exportSPKI, generateKeyPair, type JWTPayload, SignJWT } from "jose";

/** Somebody who signs tokens, with the keys to check them. */
export async function signer(alg = "RS256") {
  const kid = crypto.randomUUID();
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid, alg, use: "sig" }] };
  return {
    jwks,
    kid,
    pem: await exportSPKI(publicKey),
    sign: (claims: JWTPayload, seconds = 300, header: Record<string, unknown> = {}) =>
      new SignJWT({ jti: crypto.randomUUID(), iat: Math.floor(Date.now() / 1000), ...claims })
        .setProtectedHeader({ alg, kid, ...header })
        .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
        .sign(privateKey),
  };
}
/** The same token with another signature. */
export const broken = (token: string) => {
  const [head, body, signature = ""] = token.split(".");
  const bytes = Buffer.from(signature, "base64url");
  bytes[bytes.length >> 1]! ^= 0xff;
  return `${head}.${body}.${bytes.toString("base64url")}`;
};
/** The same signature under other claims. */
export const altered = (token: string, claims: Record<string, unknown>) => {
  const [head, body = "", signature] = token.split(".");
  const next = { ...JSON.parse(Buffer.from(body, "base64url").toString()), ...claims };
  return `${head}.${Buffer.from(JSON.stringify(next)).toString("base64url")}.${signature}`;
};

/** A certificate authority made with openssl, the way a company would have one. */
export async function authority(name: string) {
  const folder = mkdtempSync(join(tmpdir(), "ca-"));
  const at = (file: string) => join(folder, file);
  await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout ca.key -out ca.pem -days 30 -subj /CN=${name} -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign`
    .cwd(folder)
    .quiet();
  let count = 0;
  return {
    pem: readFileSync(at("ca.pem"), "utf8"),
    /** A certificate with its key. `dates` are what openssl reads, such as 20200101000000Z. */
    async issue(cn: string, options: { use?: string; ca?: boolean; from?: string; to?: string; by?: Issued } = {}) {
      const id = `c${count++}`;
      const { use = "clientAuth", ca = false, by } = options;
      writeFileSync(
        at(`${id}.ext`),
        `basicConstraints=critical,CA:${ca ? "TRUE" : "FALSE"}\nsubjectAltName=DNS:${cn}\n${ca ? "" : `extendedKeyUsage=${use}`}\n`,
      );
      await $`openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout ${id}.key -out ${id}.csr -subj /CN=${cn}`
        .cwd(folder)
        .quiet();
      const dates = options.from && options.to ? ["-startdate", options.from, "-enddate", options.to] : ["-days", "5"];
      writeFileSync(at(`${id}.db`), "");
      writeFileSync(
        at(`${id}.conf`),
        `[ca]\ndefault_ca=own\n[own]\ndatabase=${id}.db\nnew_certs_dir=.\nrand_serial=yes\ndefault_md=sha256\npolicy=any\n[any]\ncommonName=supplied\n`,
      );
      const from = by ? by.id : "ca";
      await $`openssl ca -batch -notext -config ${id}.conf -in ${id}.csr -cert ${from}.pem -keyfile ${from}.key -out ${id}.pem -extfile ${id}.ext ${dates}`
        .cwd(folder)
        .quiet();
      const pem = readFileSync(at(`${id}.pem`), "utf8");
      return {
        id,
        pem,
        key: readFileSync(at(`${id}.key`), "utf8"),
        der: new X509Certificate(pem).raw.toString("base64"),
      };
    },
  };
}
export type Issued = { id: string; pem: string; key: string; der: string };

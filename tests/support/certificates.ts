import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { program } from "./programs";
import { type Client, owner, type TestServer, testServer } from "./server";

/** A server whose certificates name the address that it really has. */
export async function certificateServer(inFront?: (url: string) => Promise<string>) {
  const server = await testServer();
  Object.assign(server.config, { HIRZ_PKI_URL: server.url, HIRZ_URL: (await inFront?.(server.url)) ?? server.url });
  const boss = await owner(server, "Boss");
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  return { server, boss };
}
export const at = { project: "shop" };
/** The authorities and the profile that most people begin with. */
export const started = (boss: Client, permitted: string[] = []) =>
  boss.call(contract.authorities.start, { ...at, body: { name: "Shop", permitted } });

const folder = mkdtempSync(join(tmpdir(), "hirz-pem-"));
export const saved = (name: string, content: string | Uint8Array) => {
  const path = join(folder, `${crypto.randomUUID().slice(0, 8)}-${name}`);
  writeFileSync(path, content);
  return path;
};
type Issued = { certificate: string | null; chain: string };
export const pems = (text: string) => text.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----\n?/g) ?? [];

/** Exactly what OpenSSL says when it trusts nothing but the root. */
export async function openssl({ certificate, chain }: Issued, ...options: string[]) {
  const all = pems(chain);
  const [root, middle] = [
    saved("root.pem", all.at(-1)!),
    saved("chain.pem", all.slice(0, -1).join("") || certificate!),
  ];
  const result =
    await $`openssl verify -x509_strict -check_ss_sig ${options} -CAfile ${root} -untrusted ${middle} ${saved("own.pem", certificate!)}`
      .nothrow()
      .quiet();
  return result.exitCode === 0 ? "OK" : result.stderr.toString();
}
/**
 * What zlint finds against the standards for every certificate. The rules for
 * certificates of the public web are left out: those have to be ordered in public.
 */
export async function lint(certificate: string) {
  const zlint = join(await program("zlint"), "zlint");
  const sources = "RFC3279,RFC5280,RFC5480,RFC5891,RFC6962,RFC8813,Community";
  const found = await $`${zlint} -includeSources ${sources} ${saved("lint.pem", certificate)}`.quiet().json();
  return Object.entries(found as Record<string, { result: string }>)
    .filter(([, { result }]) => ["warn", "error", "fatal"].includes(result))
    .map(([name, { result }]) => `${result} ${name}`);
}
/** What a client asks the authority itself. */
export async function ocsp({ certificate, chain }: Issued) {
  const all = pems(chain);
  const [issuer, own] = [saved("issuer.pem", all[0]!), saved("own.pem", certificate!)];
  const url = (await $`openssl x509 -in ${own} -noout -ocsp_uri`.text()).trim();
  const root = saved("root.pem", all.at(-1)!);
  const result = await $`openssl ocsp -issuer ${issuer} -cert ${own} -url ${url} -CAfile ${root}`.nothrow().quiet();
  return result.stdout.toString() + result.stderr.toString();
}
export type CertificateTests = { server: TestServer; boss: Awaited<ReturnType<typeof owner>> };

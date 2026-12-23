import { createHash } from "node:crypto";
import { newPair, writeRequest } from "@hirz/certificates";
import { CompactSign, calculateJwkThumbprint, exportJWK, FlattenedSign, generateKeyPair, type JWK } from "jose";

type Keys = { privateKey: CryptoKey; jwk: JWK; alg: string };
export const accountKey = async (alg = "ES256"): Promise<Keys> => {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  return { privateKey, jwk: await exportJWK(publicKey), alg };
};
export type Reply = { status: number; body: any; headers: Headers };
export type Twist = { nonce?: string; url?: string; head?: object; keys?: Keys; type?: string };

/** An ACME client that can also do everything wrong. The right things are for certbot and the others. */
export async function acmeClient(directory: string, bind?: { user: string; secret: string }, alg?: string) {
  const at = await (await fetch(directory)).json();
  const keys = await accountKey(alg);
  const nonce = async () => (await fetch(at.newNonce, { method: "HEAD" })).headers.get("replay-nonce")!;
  let kid: string | undefined;
  const sign = async (url: string, payload: unknown, twist: Twist = {}) => {
    const own = twist.keys ?? keys;
    const head = {
      ...{ alg: own.alg, url: twist.url ?? url, nonce: twist.nonce ?? (await nonce()) },
      ...(kid && !twist.keys ? { kid } : { jwk: own.jwk }),
      ...twist.head,
    };
    const text = payload === "" ? "" : JSON.stringify(payload);
    return new FlattenedSign(Buffer.from(text)).setProtectedHeader(head).sign(own.privateKey);
  };
  const send = async (url: string, body: unknown, type = "application/jose+json"): Promise<Reply> => {
    const answer = await fetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": type } });
    const text = await answer.text();
    return {
      status: answer.status,
      headers: answer.headers,
      body: /json/.test(answer.headers.get("content-type") ?? "") ? JSON.parse(text) : text,
    };
  };
  const post = async (url: string, payload: unknown = "", twist?: Twist) =>
    send(url, await sign(url, payload, twist), twist?.type);
  const binding = async ({ user, secret }: { user: string; secret: string }, jwk = keys.jwk, url = at.newAccount) => {
    const signed = await new CompactSign(Buffer.from(JSON.stringify(jwk)))
      .setProtectedHeader({ alg: "HS256", kid: user, url })
      .sign(Buffer.from(secret, "base64url"));
    const [head, payload, signature] = signed.split(".");
    return { protected: head, payload, signature };
  };
  const register = async (more: object = {}) => {
    const answer = await post(at.newAccount, {
      ...(bind && { externalAccountBinding: await binding(bind) }),
      ...more,
    });
    if (answer.status < 300) kid = answer.headers.get("location")!;
    return answer;
  };
  const order = (...names: string[]) =>
    post(at.newOrder, {
      identifiers: names.map((value) => ({ type: /^[\d.]+$|:/.test(value) ? "ip" : "dns", value })),
    });
  const request = async (names: string[], commonName?: string) => {
    const { key } = await newPair("ecdsa-p256");
    const pem = writeRequest(key, { commonName }, { names });
    return { key, csr: Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64").toString("base64url") };
  };
  return {
    ...{ at, keys, nonce, sign, send, post, binding, register, order, request },
    get kid() {
      return kid!;
    },
    /** What stands at the address, or its hash in the record. */
    answerTo: async (token: string) => {
      const text = `${token}.${await calculateJwkThumbprint(keys.jwk)}`;
      return { text, hash: createHash("sha256").update(text).digest() };
    },
    /** From the names to the certificate, for a program that does not have to prove anything. */
    issue: async (...names: string[]) => {
      const placed = await order(...names);
      const { key, csr } = await request(names);
      const done = await post(placed.body.finalize, { csr });
      const pem = (await post(done.body.certificate)).body as string;
      return { placed, done, key, pem };
    },
  };
}

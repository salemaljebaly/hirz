import { createHmac, createPrivateKey, createSign, createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import type { Fetch } from "@hirz/providers";
import { AwsClient } from "aws4fetch";
import { signer } from "./tokens";

/**
 * Stand-ins for clouds that only exist on the internet. Each one checks the
 * signature by itself, as the real one does, so a wrong proof is not taken.
 */
export type Route = (request: Request) => Response | Promise<Response>;
/** Requests to these hosts go to the stand-ins, and the rest where they were going. */
export const network =
  (routes: Record<string, Route>): Fetch =>
  async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const route = routes[url.host];
    return route ? route(new Request(input as string, init)) : fetch(input as string, init);
  };
const no = (status = 403) => new Response(JSON.stringify({ error: "denied" }), { status });

export function awsSts(arn: string, account: string) {
  const [accessKeyId, secretAccessKey] = ["AKIATESTTESTTESTTEST", randomUUID() + randomUUID()];
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "sts", region: "us-east-1" });
  const body = "Action=GetCallerIdentity&Version=2011-06-15";
  const url = "https://sts.us-east-1.amazonaws.com/";
  const plain = { "content-type": "application/x-www-form-urlencoded; charset=utf-8" };
  const route: Route = async (request) => {
    const sent = await request.text();
    const given = request.headers.get("authorization") ?? "";
    const names = /SignedHeaders=([^,]+)/.exec(given)?.[1]?.split(";") ?? [];
    const headers = Object.fromEntries(
      names.filter((n) => n !== "host").map((n) => [n, request.headers.get(n) ?? ""] as const),
    );
    const again = await client.sign(request.url, {
      method: "POST",
      body: sent,
      headers,
      aws: { datetime: headers["x-amz-date"] ?? "", allHeaders: true },
    });
    if (again.headers.get("authorization") !== given) return no();
    return new Response(
      `<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>${arn}</Arn><UserId>AROA:x</UserId><Account>${account}</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
    );
  };
  return {
    routes: { "sts.us-east-1.amazonaws.com": route },
    async proof(audience: string, at = new Date()) {
      const datetime = at.toISOString().replace(/[-:]|\.\d+/g, "");
      const signed = await client.sign(url, {
        method: "POST",
        body,
        headers: { ...plain, "x-hirz-audience": audience },
        aws: { datetime, allHeaders: true },
      });
      return { headers: Object.fromEntries(signed.headers), body };
    },
  };
}

export async function jwksAt(host: string, path: string) {
  const keys = await signer();
  const route: Route = (request) => (new URL(request.url).pathname === path ? Response.json(keys.jwks) : no(404));
  return { ...keys, routes: { [host]: route } };
}

const strict = (text: string) =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export function aliyunSts(arn: string) {
  const [id, key] = ["LTAItest", randomUUID()];
  const signature = (search: URLSearchParams) => {
    const text = [...search]
      .filter(([name]) => name !== "Signature")
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => `${strict(name)}=${strict(value)}`)
      .join("&");
    return createHmac("sha1", `${key}&`)
      .update(`GET&%2F&${strict(text)}`)
      .digest("base64");
  };
  const route: Route = (request) => {
    const search = new URL(request.url).searchParams;
    return signature(search) === search.get("Signature") ? Response.json({ Arn: arn, AccountId: "1" }) : no();
  };
  return {
    routes: { "sts.aliyuncs.com": route },
    proof(audience: string, at = new Date()) {
      const search = new URLSearchParams({
        Action: "GetCallerIdentity",
        Version: "2015-04-01",
        Format: "JSON",
        AccessKeyId: id,
        SignatureMethod: "HMAC-SHA1",
        SignatureVersion: "1.0",
        SignatureNonce: randomUUID(),
        Timestamp: at.toISOString().replace(/\.\d+/, ""),
        HirzAudience: audience,
      });
      search.set("Signature", signature(search));
      return { url: `https://sts.aliyuncs.com/?${search}`, headers: {} };
    },
  };
}

export function oracleIdentity(tenancy: string, user: string) {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const host = "identity.eu-frankfurt-1.oraclecloud.com";
  const path = `/20160918/users/${user}`;
  const lines = (names: string[], headers: Record<string, string>) =>
    names.map((n) => `${n}: ${n === "(request-target)" ? `get ${path}` : headers[n]}`).join("\n");
  const route: Route = (request) => {
    const given = request.headers.get("authorization") ?? "";
    const part = (name: string) => new RegExp(`${name}="([^"]+)"`).exec(given)?.[1] ?? "";
    const names = part("headers").split(" ");
    const headers = Object.fromEntries(
      names.filter((n) => n[0] !== "(").map((n) => [n, n === "host" ? host : (request.headers.get(n) ?? "")]),
    );
    const right = createVerify("RSA-SHA256")
      .update(lines(names, headers))
      .verify(pair.publicKey, part("signature"), "base64");
    return right && new URL(request.url).pathname === path
      ? Response.json({ id: user, compartmentId: tenancy, name: "api" })
      : no(401);
  };
  return {
    routes: { [host]: route },
    proof(audience: string, at = new Date()) {
      const names = ["x-date", "(request-target)", "host", "x-hirz-audience"];
      const headers: Record<string, string> = { "x-date": at.toUTCString(), host, "x-hirz-audience": audience };
      const signature = createSign("RSA-SHA256")
        .update(lines(names, headers))
        .sign(createPrivateKey(pair.privateKey.export({ type: "pkcs8", format: "pem" })), "base64");
      headers.authorization = `Signature version="1",keyId="${tenancy}/${user}/aa:bb",algorithm="rsa-sha256",headers="${names.join(" ")}",signature="${signature}"`;
      return { url: `https://${host}${path}`, headers };
    },
  };
}

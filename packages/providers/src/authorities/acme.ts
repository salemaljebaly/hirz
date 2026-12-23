import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { ask, type Fetch, ProviderError, part, rest, soon, trusting } from "../http";
import { already, type DnsRecord, inside, type Orders, ordering, pemsIn, type RevokeReason } from "./authority";

type Directory = Record<"newNonce" | "newAccount" | "newOrder" | "revokeCert", string> & {
  meta?: { externalAccountRequired?: boolean; profiles?: Record<string, string> };
};
type Wrong = { type?: string; detail?: string; subproblems?: Wrong[] };
type Order = { status: string; authorizations: string[]; finalize: string; certificate?: string; error?: Wrong };
type Challenge = { type: string; url: string; token: string; status: string; error?: Wrong };
type Proof = { status: string; identifier: { value: string }; challenges: Challenge[] };
type Answer<T> = { body: T; place: string | null };
type Binding = { keyId: string; macKey: string };
type Options = {
  title: string;
  directory: () => Promise<string>;
  email?: string | undefined;
  /** What the authority gave to somebody it knows already. Asked for only when the account is new. */
  binding?: (() => Promise<Binding | undefined>) | undefined;
  accountKey?: string | undefined;
  account?: string | undefined;
};
const encoded = (value: object | string) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const kindOf = ({ type = "" }: Wrong) => type.split(":").at(-1)!.slice(0, 60);
const sentence = (wrong: Wrong | undefined) =>
  (wrong?.subproblems?.[0]?.detail ?? wrong?.detail ?? "It did not say why.").slice(0, 300);
const reasons: Record<RevokeReason, number> = {
  unspecified: 0,
  keyCompromise: 1,
  affiliationChanged: 3,
  superseded: 4,
  cessationOfOperation: 5,
  privilegeWithdrawn: 9,
};

/** An authority that speaks ACME (RFC 8555). The account is a key that is made here, once. */
export function acmeAccount(options: Options, send: Fetch) {
  const { title } = options;
  let { account, accountKey } = options;
  let at: Promise<Directory> | undefined;
  const directory = () => {
    at ??= options
      .directory()
      .then((url) => ask<Directory>(title, () => send(url, { signal: soon(), headers: { "user-agent": "hirz" } })));
    at.catch(() => {
      at = undefined;
    });
    return at;
  };
  const nonces: string[] = [];
  const keep = ({ headers }: Response) => {
    const nonce = headers.get("replay-nonce");
    if (nonce && nonces.length < 8) nonces.push(nonce);
  };
  const nonce = async () => {
    const { newNonce } = await directory();
    if (!nonces.length)
      await ask(
        title,
        () => send(newNonce, { method: "HEAD", signal: soon() }),
        async (response) => keep(response),
      );
    return nonces.shift()!;
  };
  const jwkOf = (key: string) => {
    const { crv, kty, x, y } = createPublicKey(createPrivateKey(key)).export({ format: "jwk" });
    return { crv, kty, x, y } as Record<string, string>;
  };
  /** A signed message. What somebody else already knows may be sent again, when only its number was too old. */
  async function post<T>(url: string, payload: object | "" = "", key = accountKey!): Promise<Answer<T>> {
    for (let tries = 1; ; tries++) {
      const who = account ? { kid: account } : { jwk: jwkOf(key) };
      const head = encoded({ alg: "ES256", nonce: await nonce(), url, ...who });
      const content = payload === "" ? "" : encoded(payload);
      const signature = sign("sha256", Buffer.from(`${head}.${content}`), { key, dsaEncoding: "ieee-p1363" });
      const body = JSON.stringify({ protected: head, payload: content, signature: signature.toString("base64url") });
      const headers = { "content-type": "application/jose+json", "user-agent": "hirz" };
      try {
        return await ask(
          title,
          async () => {
            const response = await send(url, { method: "POST", headers, body, signal: soon(30) });
            keep(response);
            if (response.ok || response.status >= 500) return response;
            const wrong: Wrong = await response.json().catch(() => ({}));
            const kind = kindOf(wrong) || String(response.status);
            const wait = Number(response.headers.get("retry-after")) || undefined;
            const status = { rateLimited: 429, accountDoesNotExist: 401 }[kind] ?? response.status;
            throw new ProviderError(title, status, kind, `${title} refused: ${sentence(wrong)}`, wait);
          },
          async (response) => {
            const text = await response.text();
            const json = /json/.test(response.headers.get("content-type") ?? "");
            return { body: json ? JSON.parse(text) : text, place: response.headers.get("location") };
          },
        );
      } catch (error) {
        if (!(error instanceof ProviderError && error.code === "badNonce") || tries === 6) throw error;
      }
    }
  }
  /** Says who we are. With a key that is known already nothing new is made. */
  async function register() {
    if (account) return;
    accountKey ??= generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const { newAccount } = await directory();
    const binding = await options.binding?.();
    const bound = () => {
      const head = encoded({ alg: "HS256", kid: binding!.keyId, url: newAccount });
      const content = encoded(jwkOf(accountKey!));
      const mac = createHmac("sha256", Buffer.from(binding!.macKey, "base64url")).update(`${head}.${content}`);
      return { protected: head, payload: content, signature: mac.digest("base64url") };
    };
    const { place } = await post(newAccount, {
      termsOfServiceAgreed: true,
      ...(options.email && { contact: [`mailto:${options.email}`] }),
      ...(binding && { externalAccountBinding: bound() }),
    });
    if (!place) throw new ProviderError(title, 0, "unexpected_answer", `${title} gave no account.`);
    account = place;
  }
  return {
    title,
    directory,
    post,
    /** What a server has to show for a word that the authority made up (RFC 8555, 8.1). */
    proofOf(token: string) {
      const { crv, kty, x, y } = jwkOf(accountKey!);
      const thumbprint = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
      return createHash("sha256").update(`${token}.${thumbprint}`).digest("base64url");
    },
    async check() {
      await register();
      const { body } = await post<{ status: string }>(account!);
      if (body.status !== "valid")
        throw new ProviderError(title, 401, "no_account", `${title} has closed this account.`);
      return account!;
    },
    learned: () => ({ account, accountKey }),
  };
}
type Acme = ReturnType<typeof acmeAccount>;

function orders({ title, directory, post, proofOf }: Acme, { profile }: { profile?: string | undefined }): Orders {
  const place: Orders["order"] = async ({ names }) => {
    const { newOrder } = await directory();
    const identifiers = names.map((value) => ({ type: "dns", value }));
    const { place: url } = await post<Order>(newOrder, { identifiers, ...(profile && { profile }) });
    if (!url) throw new ProviderError(title, 0, "unexpected_answer", `${title} gave no order.`);
    return { state: "waiting", reference: { url }, soon: true };
  };
  return {
    order: place,
    // An order that nobody finishes signs nothing. What signs is the last step, and that belongs to one order.
    find: async () => undefined,
    async look({ request }, reference, publish) {
      const soonAgain = { state: "waiting", reference, soon: true } as const;
      const { body: order } = await post<Order>(reference.url as string);
      const proofs = async () => Promise.all(order.authorizations.map(async (url) => (await post<Proof>(url)).body));
      if (order.status === "valid") {
        const { body } = await post<string>(order.certificate!);
        return { state: "done", reference, pems: pemsIn(body) };
      }
      if (order.status === "invalid") {
        const failed = (await proofs()).flatMap(({ identifier, challenges }) =>
          challenges.flatMap(({ error }) => (error ? [`${identifier.value}: ${sentence(error)}`] : [])),
        );
        return { state: "refused", problem: `${title} refused: ${failed[0] ?? sentence(order.error)}` };
      }
      if (order.status === "processing") return soonAgain;
      if (order.status === "ready") {
        await post(order.finalize, { csr: Buffer.from(inside(request!), "base64").toString("base64url") });
        return soonAgain;
      }
      const open: Challenge[] = [];
      const records: DnsRecord[] = [];
      for (const { status, identifier, challenges } of await proofs()) {
        if (status === "valid") continue;
        const challenge = challenges.find(({ type }) => type === "dns-01");
        if (!challenge)
          return { state: "refused", problem: `${title} takes no proof over DNS for ${identifier.value}.` };
        open.push(challenge);
        records.push({ name: `_acme-challenge.${identifier.value}`, type: "TXT", value: proofOf(challenge.token) });
      }
      const asked = open.every(({ status }) => status !== "pending");
      if (!asked && !(await publish(records))) return { state: "waiting", reference };
      for (const { status, url } of open) if (status === "pending") await post(url, {});
      return soonAgain;
    },
    // Nothing is signed before the last step, and nobody takes that one now.
    async cancel({ url }) {
      const { body } = await post<Order>(url as string);
      return !["processing", "valid"].includes(body.status);
    },
    async revoke({ pem }, reason) {
      const { revokeCert } = await directory();
      const certificate = Buffer.from(inside(pem), "base64").toString("base64url");
      await already(
        post(revokeCert, { certificate, reason: reasons[reason] }),
        ({ code }) => code === "alreadyRevoked",
      );
    },
  };
}
const profiles = async ({ directory }: Acme) =>
  Object.entries((await directory()).meta?.profiles ?? {}).map(([value, about]) => ({
    value,
    label: about ? `${value}: ${about}`.slice(0, 200) : value,
  }));

export const acmeConnection = (settings: ConnectionSettings<"acme">, send: Fetch) => {
  const { directory, keyId, macKey, ca } = settings;
  const binding = keyId && macKey ? async () => ({ keyId, macKey }) : undefined;
  return acmeAccount(
    { ...settings, title: new URL(directory).hostname, directory: async () => directory, binding },
    trusting(send, ca),
  );
};
export const letsEncryptConnection = ({ staging, ...own }: ConnectionSettings<"lets-encrypt">, send: Fetch) => {
  const directory = `https://acme-${staging ? "staging-" : ""}v02.api.letsencrypt.org/directory`;
  return acmeAccount({ ...own, title: "Let's Encrypt", directory: async () => directory }, send);
};
export function zerosslConnection({ apiKey, ...own }: ConnectionSettings<"zerossl">, send: Fetch) {
  const title = "ZeroSSL";
  /** The key of the account at ZeroSSL opens the door for the one that we make. */
  const binding = async () => {
    const api = rest(title, "https://api.zerossl.com", {}, send);
    type Given = { success: number | boolean; eab_kid?: string; eab_hmac_key?: string };
    const given = await api<Given>("POST", `/acme/eab-credentials?access_key=${part(apiKey)}`);
    if (!given.eab_kid || !given.eab_hmac_key)
      throw new ProviderError(title, 401, "bad_key", `${title} does not know this key.`);
    return { keyId: given.eab_kid, macKey: given.eab_hmac_key };
  };
  return acmeAccount({ ...own, title, directory: async () => "https://acme.zerossl.com/v2/DV90", binding }, send);
}
export function godaddyConnection({ key, keySecret, customer, ...own }: ConnectionSettings<"godaddy">, send: Fetch) {
  const title = "GoDaddy";
  const api = rest(title, "https://api.godaddy.com", { authorization: `sso-key ${key}:${keySecret}` }, send);
  type Given = { directoryUrl: string; keyId: string; hmacKey: string };
  let given: Promise<Given> | undefined;
  const door = () => {
    given ??= (async () => {
      const { customerId } = await api("GET", `/v1/shoppers/${part(customer)}?includes=customerId`);
      return api<Given>("GET", `/v2/customers/${part(customerId)}/certificates/acme/externalAccountBinding`);
    })();
    return given;
  };
  return acmeAccount(
    {
      ...{ ...own, title },
      directory: async () => (await door()).directoryUrl,
      binding: async () => ({ keyId: (await door()).keyId, macKey: (await door()).hmacKey }),
    },
    send,
  );
}

const choices = { profile: profiles };
export const acmeOrders = ordering<Acme, "acme">("acme", { orders, choices });
export const letsEncryptOrders = ordering<Acme, "lets-encrypt">("lets-encrypt", { orders, choices });
export const zerosslOrders = ordering<Acme, "zerossl">("zerossl", { orders, choices });
export const godaddyOrders = ordering<Acme, "godaddy">("godaddy", { orders: (acme) => orders(acme, {}) });

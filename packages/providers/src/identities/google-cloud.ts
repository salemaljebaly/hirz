import "reflect-metadata";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { X509CertificateGenerator } from "@peculiar/x509";
import { issuing, rotating } from "../credentials";
import { orNone, ProviderError, part } from "../http";
import type { Google } from "../services/google-cloud";
import type { Choice } from "../sync";

const iam = "https://iam.googleapis.com/v1";
type Key = { name: string; keyType?: string; validBeforeTime?: string };
/**
 * Keys of a service account. We make the pair ourselves and hand in a
 * certificate, so the private half never travels, the key ends by itself, and
 * the name in the certificate tells later which one it is.
 */
function keysOf(service: Google, account: string) {
  const api = service.service(iam);
  const at = `/projects/-/serviceAccounts/${part(account)}`;
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  return {
    async find(name: string) {
      const { keys = [] } = (await orNone(api<{ keys?: Key[] }>("GET", `${at}/keys?keyTypes=USER_MANAGED`))) ?? {};
      const found = [];
      for (const { name: key } of keys) {
        const one = await orNone(api("GET", `/${key}?publicKeyType=TYPE_X509_PEM_FILE`));
        const pem = Buffer.from(one?.publicKeyData ?? "", "base64").toString();
        if (pem && subjectOf(pem) === name) found.push({ key });
      }
      return found;
    },
    async make(name: string, until: Date) {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" });
      const signingKey = await crypto.subtle.importKey("pkcs8", pkcs8, algorithm, true, ["sign"]);
      const { kty, n, e } = privateKey.export({ format: "jwk" });
      const publicKey = await crypto.subtle.importKey("jwk", { kty: kty!, n: n!, e: e! }, algorithm, true, ["verify"]);
      const certificate = await X509CertificateGenerator.createSelfSigned({
        name: `CN=${name}`,
        // Clocks differ a little.
        notBefore: new Date(Date.now() - 300_000),
        notAfter: until,
        keys: { privateKey: signingKey, publicKey },
        signingAlgorithm: algorithm,
      });
      const publicKeyData = Buffer.from(certificate.toString("pem")).toString("base64");
      const { name: key } = await api<Key>("POST", `${at}/keys:upload`, { publicKeyData });
      const { projectId, uniqueId } = await api("GET", at);
      const file = {
        type: "service_account",
        project_id: projectId,
        private_key_id: key.split("/").at(-1),
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
        client_email: account,
        client_id: uniqueId,
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        universe_domain: "googleapis.com",
      };
      return { handle: { key }, file: JSON.stringify(file, null, 2) };
    },
    remove: (key: unknown) => orNone(api("DELETE", `/${key}`)),
  };
}
const subjectOf = (pem: string) => /CN=([^,\n]+)/.exec(new X509Certificate(pem).subject)?.[1];
const accounts = async (service: Google): Promise<Choice[]> => {
  const { accounts = [] } = await service.service(iam)<{ accounts?: { email: string; displayName?: string }[] }>(
    "GET",
    `/projects/${part(service.project)}/serviceAccounts?pageSize=100`,
  );
  return accounts.map(({ email, displayName }) => ({ value: email, label: displayName || email }));
};

export const googleDynamic = issuing<Google, "gcp-iam">("gcp-iam", {
  issuer(service, { account, gives, scopes }) {
    const { find, make, remove } = keysOf(service, account);
    if (gives === "key")
      return {
        async issue({ name, until }) {
          const { handle, file } = await make(name, until);
          return { handle, fields: { account, key: file } };
        },
        async remove({ name, handle }) {
          for (const { key } of handle ? [handle] : await find(name)) await remove(key);
        },
      };
    return {
      async issue({ until }) {
        const seconds = Math.min(3600, Math.max(60, Math.ceil((until.getTime() - Date.now()) / 1000)));
        const api = service.service("https://iamcredentials.googleapis.com/v1");
        const answer = await api("POST", `/projects/-/serviceAccounts/${part(account)}:generateAccessToken`, {
          scope: scopes,
          lifetime: `${seconds}s`,
        });
        return { fields: { account, token: answer.accessToken }, until: new Date(answer.expireTime) };
      },
      remove: async () => false,
    };
  },
  choices: { account: accounts },
});
const years = 10 * 365 * 86_400_000;
export const googleRotation = rotating<Google, "gcp-service-account-key">("gcp-service-account-key", {
  rotor(service, { account }) {
    const { find, make, remove } = keysOf(service, account);
    return {
      how: "keys",
      find,
      async make(name) {
        const { handle, file } = await make(name, new Date(Date.now() + years));
        return { handle, fields: { key: file } };
      },
      /** A new key is known everywhere after up to a minute. */
      async check({ key = "" }) {
        for (let i = 0; ; i++)
          try {
            return await service.signIn(key);
          } catch (error) {
            if (i === 30 || !(error instanceof ProviderError && error.denied)) throw error;
            await Bun.sleep(2000);
          }
      },
      remove: ({ key }) => remove(key),
    };
  },
  choices: { account: accounts },
});

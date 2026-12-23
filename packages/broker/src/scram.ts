import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

/** Proves that it knows the password without sending it, as RFC 7677 describes. PostgreSQL has heard the name before. */
export function scram(password: string, name = "") {
  const nonce = randomBytes(18).toString("base64");
  const first = `n=${name.replaceAll("=", "=3D").replaceAll(",", "=2C")},r=${nonce}`;
  let expected = "";
  return {
    first: `n,,${first}`,
    final(said: string) {
      const { r = "", s = "", i = "" } = Object.fromEntries(said.split(",").map((part) => [part[0], part.slice(2)]));
      if (!r.startsWith(nonce)) throw new Error("The database gave a wrong answer to the sign-in.");
      const salted = pbkdf2Sync(password.normalize("NFKC"), Buffer.from(s, "base64"), Number(i), 32, "sha256");
      const hmac = (key: Buffer, what: string) => createHmac("sha256", key).update(what).digest();
      const clientKey = hmac(salted, "Client Key");
      const last = `c=biws,r=${r}`;
      const all = `${first},${said},${last}`;
      const signature = hmac(createHash("sha256").update(clientKey).digest(), all);
      expected = hmac(hmac(salted, "Server Key"), all).toString("base64");
      return `${last},p=${Buffer.from(clientKey.map((byte, at) => byte ^ signature[at]!)).toString("base64")}`;
    },
    check(said: string) {
      if (said !== `v=${expected}`) throw new Error("The database could not prove that it knows the user.");
    },
  };
}

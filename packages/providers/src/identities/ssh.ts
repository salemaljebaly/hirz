import { randomBytes } from "node:crypto";
import { utils } from "ssh2";
import { issuing } from "../credentials";
import { ProviderError } from "../http";

const number = (value: number | bigint, bytes: 4 | 8) => {
  const out = Buffer.alloc(bytes);
  if (bytes === 4) out.writeUInt32BE(Number(value));
  else out.writeBigUInt64BE(BigInt(value));
  return out;
};
const text = (value: string | Buffer) => {
  const body = Buffer.from(value as string);
  return Buffer.concat([number(body.length, 4), body]);
};
const pack = (values: string[]) => text(Buffer.concat(values.map(text)));
const signer = (key: string) => {
  const parsed = utils.parseKey(key);
  const [one] = Array.isArray(parsed) ? parsed : [parsed];
  if (!one || one instanceof Error || !one.isPrivateKey())
    throw new ProviderError("SSH", 400, "bad_key", "This is not a private key without a passphrase.");
  return one;
};
/** Two numbers after each other: OpenSSL writes them the ASN.1 way, OpenSSH with a length before each. */
const pairOf = (signature: Buffer) => {
  let at = signature[1]! & 0x80 ? 3 : 2;
  const next = () => {
    const from = at + 2;
    at = from + signature[at + 1]!;
    return text(signature.subarray(from, at));
  };
  return Buffer.concat([next(), next()]);
};
const lineOf = (key: ReturnType<typeof signer>, comment: string) =>
  `${key.type} ${key.getPublicSSH().toString("base64")} ${comment}`;

/** PROTOCOL.certkeys of OpenSSH: a certificate for a key that was made a moment ago. */
export function sshCertificate(
  authority: string,
  publicKey: string,
  wants: {
    id: string;
    users: string[];
    from: Date;
    until: Date;
    options: Record<string, string>;
    extensions: string[];
  },
) {
  const by = signer(authority);
  const [, blob = ""] = publicKey.split(" ");
  // The key itself is what comes after its type.
  const raw = Buffer.from(blob, "base64").subarray(4 + "ssh-ed25519".length + 4);
  const options = Object.entries(wants.options)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, value]) => Buffer.concat([text(name), text(text(value))]));
  const extensions = [...wants.extensions].sort().map((name) => Buffer.concat([text(name), text("")]));
  const type = "ssh-ed25519-cert-v01@openssh.com";
  const body = Buffer.concat([
    text(type),
    text(randomBytes(32)),
    text(raw),
    randomBytes(8),
    number(1, 4),
    text(wants.id),
    pack(wants.users),
    number(Math.floor(wants.from.getTime() / 1000), 8),
    number(Math.ceil(wants.until.getTime() / 1000), 8),
    text(Buffer.concat(options)),
    text(Buffer.concat(extensions)),
    text(""),
    text(by.getPublicSSH()),
  ]);
  const rsa = by.type === "ssh-rsa";
  const signature = by.sign(body, rsa ? "sha512" : undefined) as Buffer | Error;
  if (signature instanceof Error) throw new ProviderError("SSH", 400, "bad_key", "This key cannot sign.");
  const signed = text(
    Buffer.concat([
      text(rsa ? "rsa-sha2-512" : by.type),
      text(by.type.startsWith("ecdsa") ? pairOf(signature) : signature),
    ]),
  );
  return `${type} ${Buffer.concat([body, signed]).toString("base64")} ${wants.id}`;
}
export const sshDynamic = issuing<undefined, "ssh">("ssh", {
  issuer: (_, { users, terminal, forwarding, networks, key }) => ({
    async issue({ name, until }) {
      const pair = utils.generateKeyPairSync("ed25519", { comment: name });
      const certificate = sshCertificate(key!, pair.public, {
        id: name,
        users,
        // Clocks differ a little.
        from: new Date(Date.now() - 60_000),
        until,
        options: networks.length ? { "source-address": networks.join(",") } : {},
        extensions: [
          ...(terminal ? ["permit-pty", "permit-user-rc"] : []),
          ...(forwarding ? ["permit-port-forwarding", "permit-agent-forwarding", "permit-X11-forwarding"] : []),
        ],
      });
      return { fields: { privateKey: pair.private, certificate, publicKey: pair.public, users: users.join(",") } };
    },
    remove: async () => false,
  }),
  prepare(settings) {
    const key = settings.key || utils.generateKeyPairSync("ed25519", { comment: "hirz" }).private;
    return { settings: { ...settings, key }, publicKey: lineOf(signer(key), "hirz") };
  },
});

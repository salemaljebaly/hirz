import { Authority, keyPem, newPair } from "@hirz/certificates";
import { serverAuthorities } from "@hirz/db";
import type { Services } from "../../core/context";

const name = "kmip";
/** Databases ask this rarely, and some of them are old, so its keys are RSA. */
const type = "rsa";

/**
 * The one authority of this server for KMIP. It signs what the server shows
 * and what its clients show. All copies of the server share it.
 */
export async function kmipAuthority({ system, keys }: Pick<Services, "system" | "keys">): Promise<Authority> {
  const [held] = await system.select().from(serverAuthorities);
  if (held) return Authority.read({ certificate: held.certificate, key: await keys.openForServer(name, held) });
  const made = await Authority.make("Hirz KMIP", type);
  await system
    .insert(serverAuthorities)
    .values({ name, certificate: made.certificate, ...(await keys.sealForServer(name, made.key)) })
    .onConflictDoNothing();
  // Another copy of the server may have been faster.
  return kmipAuthority({ system, keys });
}

/** A certificate for somebody whose key is made here. */
export async function issue(authority: Authority, subject: Omit<Parameters<Authority["sign"]>[0], "key">) {
  const pair = await newPair(type);
  return { key: await keyPem(pair.privateKey), certificate: await authority.sign({ ...subject, key: pair.publicKey }) };
}

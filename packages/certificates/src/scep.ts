import { randomBytes } from "node:crypto";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import { AttributeValue } from "@peculiar/asn1-x509";
import { BadRequest, readingFrom } from "./authority";
import { der, written } from "./encode";
import { bundleOf, readEnvelope, readSigned, writeEnvelope, writeSigned } from "./message";

/** The messages of SCEP (RFC 8894). */
const at = "2.16.840.1.113733.1.9";
const ids = { type: `${at}.2`, status: `${at}.3`, fail: `${at}.4`, sender: `${at}.5`, recipient: `${at}.6` };
const transactionId = `${at}.7`;
const types = { "17": "renew", "19": "request", "20": "poll", "21": "certificate", "22": "list" } as const;
/** Why nothing was issued, in the few words that the protocol has. */
export const scepProblems = { algorithm: "0", message: "1", request: "2", time: "3", certificate: "4" } as const;

type Own = { certificate: string; key: string };
export type ScepQuestion = {
  type: (typeof types)[keyof typeof types];
  transaction: string;
  nonce: ArrayBuffer | undefined;
  /** The certificate that it was signed with: its last one, or one that it wrote itself. */
  signer: string;
  /** The request for a certificate, opened. */
  content: Buffer;
  cipher: NonNullable<Parameters<typeof writeEnvelope>[2]>;
};
/** Everything that is needed to answer, also when the answer is no. */
export type ScepHead = Pick<ScepQuestion, "transaction" | "nonce" | "signer">;
export class ScepProblem extends BadRequest {
  constructor(
    readonly head: ScepHead,
    message: string,
  ) {
    super(message);
  }
}
const textIn = (value: ArrayBuffer | undefined) => value && AsnConvert.parse(value, AttributeValue).toString();

export function readScep(bytes: Uint8Array, own: Own): ScepQuestion {
  const { content, signer, attributes } = readSigned(bytes);
  const [transaction, kind] = readingFrom(
    () => [transactionId, ids.type].map((id) => textIn(attributes.get(id))),
    "This message does not say what it wants.",
  );
  const type = types[kind as keyof typeof types];
  if (!transaction || transaction.length > 200) throw new BadRequest("This message has no transaction.");
  const head = { transaction, nonce: attributes.get(ids.sender), signer };
  if (!type) throw new ScepProblem(head, "This kind of message is not known here.");
  try {
    return { ...head, type, ...readEnvelope(content, own) };
  } catch (error) {
    throw error instanceof BadRequest ? new ScepProblem(head, error.message) : error;
  }
}
type Reply =
  | { status: "done"; certificates: string[]; cipher: ScepQuestion["cipher"] }
  | { status: "waiting" }
  | { status: "refused"; why: keyof typeof scepProblems };
const statuses = { done: "0", refused: "2", waiting: "3" };

export function writeScep({ transaction, nonce, signer }: ScepHead, reply: Reply, own: Own) {
  const text = (value: string) => written(0x13, Buffer.from(value)).buffer;
  const facts: [string, ArrayBuffer][] = [
    [ids.type, text("3")],
    [ids.status, text(statuses[reply.status])],
    ...(reply.status === "refused" ? [[ids.fail, text(scepProblems[reply.why])] as [string, ArrayBuffer]] : []),
    [transactionId, text(transaction)],
    [ids.sender, der(new OctetString(randomBytes(16))).buffer],
    ...(nonce ? [[ids.recipient, nonce] as [string, ArrayBuffer]] : []),
  ];
  const content =
    reply.status === "done" ? writeEnvelope(bundleOf(reply.certificates), signer, reply.cipher) : undefined;
  return writeSigned(content, facts, own);
}

import { BadRequest } from "@hirz/certificates";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Refusal } from "../../../core/errors";

/** The names that RFC 8555 gives to what goes wrong. */
export type ProblemKind =
  | "accountDoesNotExist"
  | "alreadyRevoked"
  | "badCSR"
  | "badNonce"
  | "badPublicKey"
  | "badRevocationReason"
  | "badSignatureAlgorithm"
  | "externalAccountRequired"
  | "invalidContact"
  | "malformed"
  | "orderNotReady"
  | "rateLimited"
  | "rejectedIdentifier"
  | "serverInternal"
  | "unauthorized"
  | "unsupportedIdentifier"
  | "userActionRequired";
type Sub = { type: string; detail: string; identifier: { type: string; value: string } };

export class Problem extends Error {
  constructor(
    readonly kind: ProblemKind,
    message: string,
    readonly status: ContentfulStatusCode = 400,
    readonly more: { subproblems?: Sub[]; algorithms?: string[] } = {},
  ) {
    super(message);
  }
  get body() {
    return { type: typeOf(this.kind), detail: this.message, status: this.status, ...this.more };
  }
}
export const typeOf = (kind: ProblemKind) => `urn:ietf:params:acme:error:${kind}`;
export const malformed = (message: string) => new Problem("malformed", message);
export const unauthorized = (message: string) => new Problem("unauthorized", message, 403);
export const missing = (what: string) => new Problem("malformed", `${what} was not found.`, 404);
/** What the rest of the product says, in the words of this protocol. */
export function problemOf(error: unknown, kind: ProblemKind = "malformed"): Problem | undefined {
  if (error instanceof Problem) return error;
  if (error instanceof BadRequest) return new Problem(kind, error.message);
  if (!(error instanceof Refusal)) return;
  if (error.code === "too_many_requests") return new Problem("rateLimited", error.message, 429);
  if (error.code === "not_allowed") return unauthorized(error.message);
  return new Problem(kind, error.message, error.code === "not_found" ? 404 : 400);
}

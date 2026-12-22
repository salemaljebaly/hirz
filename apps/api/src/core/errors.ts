import { type ErrorCode, errorCodes } from "@hirz/contracts";

/** A refusal the caller is meant to see. Anything else becomes `failed`, without details. */
export class Refusal extends Error {
  override name = "Refusal";
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.status = errorCodes[code];
  }
}
export const notFound = (what: string) => new Refusal("not_found", `${what} was not found.`);
export const done = { done: true } as const;

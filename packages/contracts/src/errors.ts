import { z } from "zod";

/** Stable codes. Clients and agents act on the code; the sentence is for people. */
export const errorCodes = {
  invalid_request: 400,
  not_signed_in: 401,
  second_factor_needed: 403,
  not_allowed: 403,
  organization_stopped: 403,
  approval_needed: 403,
  limit_reached: 403,
  payment_needed: 402,
  confirmation_needed: 409,
  network_not_allowed: 403,
  not_found: 404,
  conflict: 409,
  already_exists: 409,
  in_use: 409,
  protected: 409,
  key_reused: 422,
  rule_broken: 422,
  reference_loop: 422,
  too_large: 413,
  too_many_requests: 429,
  failed: 500,
  provider_failed: 502,
  provider_unknown: 502,
  unavailable: 503,
} as const;
export type ErrorCode = keyof typeof errorCodes;

export const ErrorBody = z.object({
  error: z.object({
    code: z.enum(Object.keys(errorCodes) as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string(),
  }),
});

import { ErrorBody, type ErrorCode } from "./errors";
import { type Answer, type BodyInput, file, type Params, type QueryInput, type Route } from "./route";

type Optional<T> = T extends undefined ? { body?: undefined } : {} extends T ? { body?: T } : { body: T };
type Needs<T> = {} extends T ? { query?: T } : { query: T };
export type CallInput<R extends Route> = Params<R> & Needs<QueryInput<R>> & Optional<BodyInput<R>>;
export type CallArguments<R extends Route> =
  {} extends CallInput<R>
    ? [input?: CallInput<R>, options?: CallOptions]
    : [input: CallInput<R>, options?: CallOptions];
export type CallOptions = {
  signal?: AbortSignal | undefined;
  headers?: Record<string, string>;
  idempotencyKey?: string;
};

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: ErrorCode | "unreachable",
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export type Caller = <R extends Route>(route: R, ...input: CallArguments<R>) => Promise<Answer<R>>;

/** True for an address on the way to which somebody else could read a token. */
export const isOpen = (address: string) => {
  const { protocol, hostname } = new URL(address);
  return protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname);
};

/** The typed client that the dashboard, the command line and the SDK share. */
export function client(options: {
  url: string;
  token?: () => string | undefined | Promise<string | undefined>;
  agent?: string;
  fetch?: typeof fetch;
}): Caller {
  return async (route, ...[input, call]) => {
    const { query, body, ...params } = (input ?? {}) as {
      query?: Record<string, unknown>;
      body?: unknown;
    } & Record<string, unknown>;
    const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent(String((params as Record<string, unknown>)[name])),
    );
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {}))
      if (value !== undefined && value !== "") search.set(name, String(value));
    const token = await options.token?.();
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${options.url}${path}${search.size ? `?${search}` : ""}`, {
        method: route.method,
        headers: {
          accept: "application/json",
          ...(token && { authorization: `Bearer ${token}` }),
          ...(options.agent && { "user-agent": options.agent }),
          ...(route.body && { "content-type": "application/json" }),
          ...(call?.idempotencyKey && { "idempotency-key": call.idempotencyKey }),
          ...call?.headers,
        },
        ...(route.body && { body: JSON.stringify(body ?? {}) }),
        ...(call?.signal && { signal: call.signal }),
      });
    } catch (error) {
      const { signal } = call ?? {};
      // Giving up after a while is the same as not reaching it. Being told to stop is not.
      if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw error;
      throw new ApiError(0, "unreachable", "The server cannot be reached.");
    }
    if (response.ok && route.response === file) return response as Answer<typeof route>;
    const answer = await response.json().catch(() => null);
    if (response.ok && answer) return answer;
    const failure = ErrorBody.safeParse(answer);
    if (!failure.success) throw new ApiError(response.status, "failed", `The server answered ${response.status}.`);
    const { code, message, details, requestId } = failure.data.error;
    throw new ApiError(response.status, code, message, details, requestId);
  };
}

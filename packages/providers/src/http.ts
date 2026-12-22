/** What another service answered. The text of its answer may repeat what was sent, so only a code and a short reason go on. */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  /** Worth trying again later: the service is down, busy, or could not be reached. */
  get mayPass() {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}
export type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type Environment = Record<string, string | undefined>;

const readCode = (answer: any, status: number): string => {
  const code =
    answer?.__type ??
    answer?.Code ??
    answer?.code ??
    answer?.error?.status ??
    answer?.error?.code ??
    answer?.error ??
    status;
  return typeof code === "object" ? String(status) : String(code).split("#").at(-1)!.slice(0, 100);
};

/** One request to another service, with a time limit, that ends in its JSON or in a `ProviderError`. */
export async function ask<T>(
  provider: string,
  request: () => Promise<Response>,
  read: (response: Response) => Promise<T> = (response) => response.json() as Promise<T>,
): Promise<T> {
  let response: Response;
  try {
    response = await request();
  } catch {
    throw new ProviderError(provider, 0, "unreachable", `${provider} cannot be reached.`);
  }
  if (response.ok) return read(response);
  const text = await response.text().catch(() => "");
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = { code: /<Code>([^<]{1,100})<\/Code>/.exec(text)?.[1] };
  }
  const code = readCode(answer, response.status);
  throw new ProviderError(provider, response.status, code, `${provider} refused: ${code} (${response.status}).`);
}
export const soon = (seconds = 15) => AbortSignal.timeout(seconds * 1000);

/** Keeps something that ends, and gets a new one a minute before it does. Many callers share one request. */
export function renewing<T extends { until: number }>(load: () => Promise<T>): () => Promise<T> {
  let held: T | undefined;
  let loading: Promise<T> | undefined;
  return async () => {
    if (held && held.until - 60_000 > Date.now()) return held;
    loading ??= load().finally(() => {
      loading = undefined;
    });
    held = await loading;
    return held;
  };
}

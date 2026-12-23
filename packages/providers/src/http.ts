/** AWS and sign-in servers say 400 and put the reason in the code. */
const refusals =
  /AccessDenied|NotAuthorized|UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch|InvalidSignature|ExpiredToken|^invalid_(client|grant)$/i;
/** What another service answered. The text of its answer may repeat what was sent, so only a code and a short reason go on. */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly code: string,
    message: string,
    /** Seconds that the service asked to wait. */
    readonly wait?: number,
  ) {
    super(message);
  }
  /** Worth trying again later: the service is down, busy, or could not be reached. */
  get mayPass() {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
  /** The request may have been carried out all the same. Only reading the other side tells. */
  get unknown() {
    return this.code === "no_answer" || this.status === 408 || (this.status >= 500 && this.status !== 503);
  }
  get limited() {
    return this.status === 429 || /throttl|rate.?limit|toomanyrequests/i.test(this.code);
  }
  get denied() {
    return this.status === 401 || this.status === 403 || refusals.test(this.code);
  }
}
export type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
/** For a service whose certificate is from an authority of its own. */
export const trusting = (send: Fetch, ca: string | undefined): Fetch =>
  ca ? (url, init) => send(url, { ...init, tls: { ca } } as RequestInit) : send;
export type Environment = Record<string, string | undefined>;

/** Says what a bare number means. What a service writes itself may repeat what we sent, so only its code is told. */
const refusal = (provider: string, status: number, code: string) => {
  const why = { 401: "it does not accept the credential", 403: "the credential may not do this", 404: "not found" }[
    status
  ];
  const own = code === String(status) ? "" : `, ${code}`;
  return why ? `${provider} refused: ${why} (${status}${own}).` : `${provider} refused: ${code} (${status}).`;
};
const readCode = (answer: any, status: number): string => {
  const code =
    answer?.__type ??
    answer?.Code ??
    answer?.code ??
    answer?.errorcode ??
    answer?.error?.status ??
    answer?.error?.code ??
    answer?.error ??
    answer?.errors?.[0]?.code ??
    status;
  return typeof code === "object" ? String(status) : String(code).split("#").at(-1)!.slice(0, 100);
};

/** The connection was never made, so nothing was asked. After any other failure the request may have arrived. */
const neverSent =
  /refused|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|CERT|SELF_SIGNED|ConnectTimeout/i;
const waitOf = ({ headers }: Response) => {
  const after = headers.get("retry-after");
  const seconds = after && (/^\d+$/.test(after) ? Number(after) : (Date.parse(after) - Date.now()) / 1000);
  if (seconds) return Math.max(1, Math.ceil(seconds));
  const reset = Number(headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset"));
  if (!reset) return;
  // Some services name the moment, others the seconds that are left.
  return Math.max(1, Math.ceil(reset > 1e9 ? reset - Date.now() / 1000 : reset));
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
  } catch (error) {
    const { name = "", code = "" } = error as { name?: string; code?: string };
    if (name === "Refusal" || error instanceof ProviderError) throw error;
    if (neverSent.test(`${name} ${code}`))
      throw new ProviderError(provider, 0, "unreachable", `${provider} cannot be reached.`);
    throw new ProviderError(provider, 0, "no_answer", `${provider} did not answer.`);
  }
  if (response.ok) {
    try {
      return await read(response);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(provider, 0, "no_answer", `${provider} answered with something that cannot be read.`);
    }
  }
  const text = await response.text().catch(() => "");
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = { code: /<Code>([^<]{1,100})<\/Code>/.exec(text)?.[1] };
  }
  const code = readCode(answer, response.status);
  // AWS says 403 also when it does not know who asks.
  const status = /^(InvalidClientTokenId|UnrecognizedClient|SignatureDoesNotMatch|InvalidAccessKeyId)/.test(code)
    ? 401
    : response.status;
  // GitHub and others say 403 when they mean "too often".
  const limited =
    response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  throw new ProviderError(
    provider,
    limited ? 429 : status,
    code,
    limited ? `${provider} asks to wait.` : refusal(provider, status, code),
    limited || response.status === 503 ? waitOf(response) : undefined,
  );
}
export const soon = (seconds = 15) => AbortSignal.timeout(seconds * 1000);

export type Rest = <T = any>(
  method: string,
  path: string,
  body?: unknown,
  options?: { headers?: Record<string, string>; read?: (response: Response) => Promise<T> },
) => Promise<T>;
const readJson = async (response: Response) => {
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
};
/** Calls to one service that speaks JSON. A body that is text or a form is sent as it is. */
export function rest(
  provider: string,
  base: string,
  headers: Record<string, string> | (() => Promise<Record<string, string>>),
  send: Fetch,
): Rest {
  return async (method, path, body, options = {}) => {
    const own = typeof headers === "function" ? await headers() : headers;
    const url = new URL(/^https?:\/\//.test(path) ? path : base + path);
    // The link to the next page comes from the service. The password goes nowhere else.
    if (url.origin !== new URL(base).origin)
      throw new ProviderError(provider, 0, "wrong_address", `${provider} pointed at another address.`);
    const plain = body === undefined || typeof body === "string" || body instanceof URLSearchParams;
    return ask(
      provider,
      () =>
        send(url, {
          method,
          headers: {
            accept: "application/json",
            "user-agent": "hirz",
            ...(!plain && { "content-type": "application/json" }),
            ...own,
            ...options.headers,
          },
          ...(body !== undefined && { body: plain ? (body as BodyInit) : JSON.stringify(body) }),
          signal: soon(30),
        }),
      options.read ?? readJson,
    );
  };
}
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
export const basic = (user: string, password: string) => ({
  authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
});
/** A part of an address. */
export const part = encodeURIComponent;
export const slashless = (url: string) => url.replace(/\/+$/, "");
/** Nothing instead of a refusal, when "it is not there" is a good answer. */
export const orNone = <T>(work: Promise<T>): Promise<T | undefined> =>
  work.catch((error) => {
    if (error instanceof ProviderError && error.status === 404) return undefined;
    throw error;
  });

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

/** Answers of GraphQL say 200 and put what went wrong inside. */
export const graphql =
  (provider: string, api: Rest, path = "") =>
  async <T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
    type Answer = { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] };
    const { data, errors } = await api<Answer>("POST", path, { query, variables });
    if (!errors?.length) return data as T;
    const said = errors[0]!;
    const text = `${said.extensions?.code ?? ""} ${said.message ?? ""}`;
    const status = /unauth|not authorized|forbidden|access denied|not logged in/i.test(text)
      ? 401
      : /rate.?limit|too many/i.test(text)
        ? 429
        : /not.?found/i.test(text)
          ? 404
          : 400;
    const code = said.extensions?.code?.slice(0, 100) ?? "refused";
    throw new ProviderError(provider, status, code, `${provider} refused: ${code}.`);
  };

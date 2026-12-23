import { ApiError, client, contract } from "@hirz/contracts";
import type { Source } from "./proxy";

/** Sessions as the server knows them. `proof` is the token of this proxy, or the key of the one session that it serves. */
export function fromServer(options: {
  url: string;
  proof: string;
  version: string;
  /** Where agents reach it, for people who look at the list. */
  address?: string | undefined;
  agent?: string;
}): Source {
  const { proof, version, address = null } = options;
  const call = client({ url: options.url, agent: options.agent ?? "hirz-proxy" });
  const { broker } = contract;
  const within = (seconds: number) => ({ signal: AbortSignal.timeout(seconds * 1000) });
  return {
    // A credential may be made for the session first.
    open: (token) => call(broker.open, { body: { proof, token } }, within(60)),
    check: async (sessions) => (await call(broker.check, { body: { proof, sessions } }, within(5))).sessions,
    ask: (question) => call(broker.ask, { body: { proof, ...question } }, within(40)),
    report: (requests) => call(broker.report, { body: { proof, requests } }, within(10)),
    hello: ({ fingerprint }) => call(broker.hello, { body: { proof, version, address, fingerprint } }, within(10)),
    setUp: (token) => call(broker.setUp, { body: { token } }, within(10)),
    child: (token, wanted) => call(broker.child, { body: { ...wanted, token } }, within(10)),
    leave: (token) => call(broker.leave, { body: { token } }, within(10)),
    isOver: (error) => error instanceof ApiError && error.code === "not_signed_in",
  };
}

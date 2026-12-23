import { ApiError, contract } from "@hirz/contracts";
import { CallFailed, decode, encode, serveCalls } from "@hirz/grpc";
import type { Context } from "../command";
import { Stop } from "../output";

const { keys } = contract;
const unavailable = 14;
/** Less than the three seconds after which the API server gives up, so it hears the reason. */
const patience = 2500;

/**
 * What the API server of Kubernetes asks to encrypt what it stores: the KMS
 * plugin, version 2. It makes a key of its own from a seed, and only the seed
 * comes here, when it starts and when the key has a new version. So a cluster
 * that runs goes on while the server of Hirz is away.
 */
export async function serveClusterKeys(
  { call, project, out }: Context,
  key: string,
  socket: string,
  words = "kubernetes",
) {
  /** The API server does not write down why it cannot go on, so it stands here: once, and once more when it is over. */
  let known = "";
  const say = (problem: string) => {
    if (problem !== known) out.note(problem || `The key ${key} works again.`);
    known = problem;
  };
  const asked = async <T>(work: (options: { signal: AbortSignal }) => Promise<T>): Promise<T> => {
    try {
      return await work({ signal: AbortSignal.timeout(patience) });
    } catch (error) {
      const told = error instanceof ApiError || error instanceof Stop;
      const problem = told ? error.message : "The server of Hirz does not answer.";
      say(problem);
      throw new CallFailed(problem, unavailable);
    }
  };
  const named = () => asked((options) => call(keys.get, { project, key }, options));
  /** The key may get another name, and never another id. */
  const idOf = (id: string, version: number) => `${id}/${version}`;
  let id = "";
  const fieldOf = (request: Uint8Array, number: number) => {
    const found = decode(request).find((field) => field.number === number)?.value;
    if (!(found instanceof Uint8Array)) throw new CallFailed("Something is missing in this message.", 3);
    return Buffer.from(found);
  };
  return serveCalls(socket, {
    "/v2.KeyManagementService/Status": async () => {
      const it = await named();
      id = it.id;
      const problem = it.state === "on" ? "" : `The key ${it.name} is turned off or being deleted.`;
      say(problem);
      return encode([
        [1, "v2"],
        [2, problem || "ok"],
        [3, idOf(it.id, it.version)],
      ]);
    },
    "/v2.KeyManagementService/Encrypt": async (request) => {
      const text = fieldOf(request, 1).toString("base64");
      id ||= (await named()).id;
      const sealed = await asked((options) =>
        call(keys.encrypt, { project, key: id, body: { text, context: words } }, options),
      );
      return encode([
        [1, sealed.ciphertext],
        [2, idOf(id, sealed.version)],
      ]);
    },
    "/v2.KeyManagementService/Decrypt": async (request) => {
      const ciphertext = fieldOf(request, 1).toString("utf8");
      // The id of the key that encrypted it stands in the request too. It is another one after somebody chose another key.
      const [from = key] = fieldOf(request, 3).toString("utf8").split("/");
      const opened = await asked((options) =>
        call(keys.decrypt, { project, key: from, body: { ciphertext, context: words } }, options),
      );
      return encode([[1, Buffer.from(opened.text, "base64")]]);
    },
  });
}

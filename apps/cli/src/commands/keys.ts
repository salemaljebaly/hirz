import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { contract, keyFacts, longestText } from "@hirz/contracts";
import { type Context, command } from "../command";
import { replaceFile } from "../files";
import { exits, put, Stop, usage } from "../output";
import { untilStopped } from "../service";
import { serveClusterKeys } from "./cluster-keys";

const { keys } = contract;
const bytesOf = async (file: string | undefined): Promise<Buffer> => {
  if (file === undefined || file === "-") return Buffer.from(await new Response(Bun.stdin.stream()).arrayBuffer());
  try {
    return readFileSync(file);
  } catch {
    throw usage(`${file} cannot be read.`);
  }
};
const base64 = (bytes: Buffer) => bytes.toString("base64");
const small = (bytes: Buffer, else_: string) => {
  if (bytes.length > longestText) throw new Stop(`This is more than a megabyte. ${else_}`, "too_large", exits.usage);
  return base64(bytes);
};
type Asked = { context?: string; signature?: string; out?: string; socket?: string; reveal: boolean };
type Work = (context: Context, key: string, file: string | undefined, asked: Asked) => Promise<number | void>;

/** A file of any size is signed by its hash, where the key can do that. */
async function signed({ call, project }: Context, key: string, file: string | undefined) {
  const content = await bytesOf(file);
  const { hashes: [hash] = [], digest } = keyFacts((await call(keys.get, { project, key })).kind);
  if (digest && hash) return { digest: createHash(hash).update(content).digest("base64"), hash };
  return { message: small(content, `The key ${key} needs the whole message. Sign a hash of it instead.`) };
}
const works: Record<string, { about: string; work: Work }> = {
  list: {
    about: "The keys of the project",
    work: async ({ out, call, project }) => {
      const { items } = await call(keys.list, { project });
      out.print(items, () =>
        out.table(
          items.map((key) => [
            key.name,
            keyFacts(key.kind).title,
            `v${key.version}`,
            key.state === "on" ? "" : key.state,
          ]),
          ["NAME", "ALGORITHM", "VERSION", ""],
        ),
      );
    },
  },
  encrypt: {
    about: "Encrypt a file of up to a megabyte",
    work: async ({ out, call, project }, key, file, { context = "" }) => {
      const text = small(await bytesOf(file), "Get a key for it with `hirz call keys.dataKey`.");
      const answer = await call(keys.encrypt, { project, key, body: { text, context } });
      out.print(answer, answer.ciphertext);
    },
  },
  decrypt: {
    about: "Decrypt it again. Needs --out or --reveal",
    work: async ({ out, call, project }, key, file, { context = "", out: to, reveal }) => {
      if (!to && !reveal) throw usage("Name a file with --out, or add --reveal to print what is in it.");
      const ciphertext = (await bytesOf(file)).toString("utf8").trim();
      const answer = await call(keys.decrypt, { project, key, body: { ciphertext, context } });
      const content = Buffer.from(answer.text, "base64");
      if (to) {
        // Only the owner reads it, also when the file was there before with other rights.
        replaceFile(to, content, { mode: 0o600 });
        return out.print({ file: to, version: answer.version }, `Written to ${to}.`);
      }
      if (out.json) return out.print(answer, "");
      await put("stdout", content);
    },
  },
  sign: {
    about: "Sign a file. The signature is printed as base64",
    work: async (context, key, file) => {
      const { out, call, project } = context;
      const answer = await call(keys.sign, { project, key, body: await signed(context, key, file) });
      out.print(answer, answer.signature);
    },
  },
  verify: {
    about: "Check a signature. Ends with 1 when it is wrong",
    work: async (context, key, file, { signature }) => {
      const { out, call, project } = context;
      if (!signature) throw usage("Pass the signature with --signature.");
      const body = { ...(await signed(context, key, file)), signature };
      const answer = await call(keys.verify, { project, key, body });
      out.print(answer, answer.valid ? `Right, signed with version ${answer.version}.` : "Wrong.");
      return answer.valid ? exits.ok : exits.failed;
    },
  },
  mac: {
    about: "Make the authentication code of a file",
    work: async ({ out, call, project }, key, file) => {
      const message = small(await bytesOf(file), "Make the code of its hash instead.");
      const answer = await call(keys.mac, { project, key, body: { message } });
      out.print(answer, answer.mac);
    },
  },
  public: {
    about: "Print the public key",
    work: async ({ out, call, project }, key) => {
      const answer = await call(keys.publicKey, { project, key });
      out.print(answer, answer.pem);
    },
  },
  kubernetes: {
    about: "Encrypt the secrets of a cluster with the key. Runs beside its API server",
    work: async (context, key, _file, { context: words, socket }) => {
      if (!socket) throw usage("Say where the API server of the cluster finds it: --socket /run/hirz/keys.sock.");
      const server = await serveClusterKeys(context, key, socket, words);
      context.out.note(`The key ${key} is at ${socket}.`);
      await untilStopped(() => server.close());
    },
  },
};
export const key = command({
  name: "key",
  about: "Encrypt, decrypt and sign with a key that never leaves the server",
  takes: `<${Object.keys(works).join(" | ")}> [<key>] [<file>]`,
  options: {
    context: { type: "string", about: "What it belongs to. Opening it needs the same words again" },
    signature: { type: "string", about: "For verify: the signature as base64" },
    out: { type: "string", about: "For decrypt: the file to write" },
    socket: { type: "string", about: "For kubernetes: where it listens" },
  },
  examples: [
    "hirz key list",
    "hirz key encrypt backups notes.txt > notes.txt.hirz",
    "hirz key decrypt backups notes.txt.hirz --out notes.txt",
    "hirz key sign releases app.tar.gz > app.tar.gz.sig",
    'hirz key verify releases app.tar.gz --signature "$(cat app.tar.gz.sig)"',
    "hirz key public releases > releases.pem",
    "hirz key kubernetes cluster --socket /run/hirz/keys.sock",
  ],
  async run(context, [what = "list", name, file], { reveal = false, ...options }) {
    const it = Object.hasOwn(works, what) ? works[what] : undefined;
    if (!it)
      throw usage(
        [
          `${what} is not something that a key does. It can:`,
          ...Object.entries(works).map(([w, { about }]) => `  ${w.padEnd(10)} ${about}`),
        ].join("\n"),
      );
    if (!name && what !== "list") throw usage("Name a key. `hirz key list` shows them.");
    const { context: words, signature, out, socket } = options;
    return it.work(context, name ?? "", file, {
      reveal,
      ...(words !== undefined && { context: words }),
      ...(signature !== undefined && { signature }),
      ...(out !== undefined && { out }),
      ...(socket !== undefined && { socket }),
    });
  },
});

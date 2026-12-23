import { createHash } from "node:crypto";
import { ProviderError } from "../http";
import { type Bundle, base64, type Destination, whole } from "./delivery";

export type FileSettings = {
  name?: string | undefined;
  files: "two" | "three" | "one" | "pfx";
  password?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
};
/** One file: its name, what is in it as base64, and whether the key is in there. */
export type Part = { name: string; data: string; secret: boolean };
/** The files of a certificate. The first one has the certificate in it. */
async function partsOf({ name, files, password }: FileSettings, bundle: Bundle): Promise<Part[]> {
  const { certificate, chain, key } = bundle;
  const part = (ending: string, text: string, secret = false) => ({ name: name + ending, data: base64(text), secret });
  if (files === "pfx") return [{ name: `${name}.pfx`, data: await bundle.pfx(password!), secret: true }];
  if (files === "one") return [part(".pem", `${whole(bundle).trim()}\n${key}`, true)];
  if (files === "two") return [part(".crt", whole(bundle)), part(".key", key, true)];
  return [part(".crt", certificate), part(".key", key, true), part(".chain.crt", chain)];
}
const endings = { two: ".crt", three: ".crt", one: ".pem", pfx: ".pfx" } as const;

/** A computer that keeps certificates in files. New ones lie under another name until all of them are there. */
export type FileHost = {
  title: string;
  /** The whole path of a file, for people. */
  path(name: string): string;
  /** The certificate in a file, or the SHA-256 of one that cannot be read. Never the key. */
  read(name: string, how: "pem" | "sum"): Promise<string | undefined>;
  write(parts: Part[]): Promise<unknown>;
  /** The new ones take their names, and the old ones are kept beside them. */
  swap(names: string[]): Promise<unknown>;
  back(names: string[]): Promise<unknown>;
  /** The old ones that were kept. */
  clean(names: string[]): Promise<unknown>;
  /** A command that somebody typed. It answers with what went wrong. */
  command(text: string): Promise<string | undefined>;
};
export const failed = (title: string, what: string, said: string) =>
  new ProviderError(title, 400, "command", `${what} ${said.trim().slice(0, 300)}`.trim());

export function filesOn(host: FileHost, settings: FileSettings): Destination {
  const { files, name, before, after } = settings;
  const first = name + endings[files];
  return {
    async serving(last) {
      if (files !== "pfx") {
        const pem = await host.read(first, "pem");
        return pem ? { name: host.path(first), pem } : undefined;
      }
      const sum = await host.read(first, "sum");
      if (!sum) return;
      // Nobody can look into it without its password, so it counts whether it is the file that we wrote.
      return { name: host.path(first), sha256: sum.toLowerCase() === last?.sum ? String(last.print) : "another" };
    },
    async put(bundle) {
      const wrong = before && (await host.command(before));
      if (wrong) throw failed(host.title, "The command that runs first failed, so nothing was written.", wrong);
      const parts = await partsOf(settings, bundle);
      await host.write(parts);
      const sum = createHash("sha256").update(Buffer.from(parts[0]!.data, "base64")).digest("hex");
      return { files: parts.map((one) => one.name), sum, print: bundle.fingerprint };
    },
    async use(now) {
      const names = now.files as string[];
      await host.swap(names);
      const wrong = after && (await host.command(after));
      if (!wrong) return;
      await host.back(names);
      await host.command(after).catch(() => undefined);
      throw failed(host.title, "The command that runs afterwards failed, so the old files are back.", wrong);
    },
    remove: ({ files }) => host.clean(files as string[]),
  };
}

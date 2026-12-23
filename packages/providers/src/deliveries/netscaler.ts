import { X509Certificate } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, ProviderError, part, rest, slashless, trusting } from "../http";
import { named, pemsOf } from "../sync";
import { authorityName, base64, delivering, isCurve, nameOf, type Shown } from "./delivery";

const title = "NetScaler";
const [exists, missing] = ["273", "258"];
const has = (error: unknown, ...codes: string[]) => error instanceof ProviderError && codes.includes(error.code);
type Pair = {
  certkey: string;
  serial?: string;
  clientcertnotafter?: string;
  publickey?: string;
  linkcertkeyname?: string;
};
type Bound = { certkeyname: string; ca?: boolean; snicert?: boolean };
export function netscalerConnection({ url, user, password, ca }: ConnectionSettings<"netscaler">, send: Fetch) {
  const headers = { "x-nitro-user": user, "x-nitro-pass": password };
  const api = rest(title, `${slashless(url)}/nitro/v1/config`, headers, trusting(send, ca));
  /** It says 200 and nothing else when a list is empty. */
  const list = async <T>(kind: string, name = ""): Promise<T[]> => {
    try {
      const answer = await api<Record<string, T | T[]>>("GET", `/${kind}${name && `/${part(name)}`}`);
      return [answer?.[kind] ?? []].flat() as T[];
    } catch (error) {
      if (has(error, missing!, "404")) return [];
      throw error;
    }
  };
  return {
    api,
    list,
    async check() {
      const [version] = await list<{ version?: string }>("nsversion");
      return `${user} (${/NS[\d.]+/.exec(String((version as { version?: string } | undefined)?.version ?? ""))?.[0] ?? title})`;
    },
  };
}
type NetScaler = ReturnType<typeof netscalerConnection>;
const folder = "/nsconfig/ssl";
export const netscalerDelivery = delivering<NetScaler, "netscaler">("netscaler", {
  to({ api, list }, { server, sni, name: base }, { keyKind }) {
    const pair = async (name: string) => (await list<Pair>("sslcertkey", name))[0];
    const shown = (found: Pair | undefined): Shown | undefined => {
      if (!found) return;
      const { certkey, serial, clientcertnotafter: end } = found;
      return { name: certkey, serial, endsAt: end ? new Date(end) : undefined };
    };
    const bound = async () =>
      (await list<Bound>("sslvserver_sslcertkey_binding", server!)).filter((one) => !one.ca && !!one.snicert === sni);
    const drop = (path: string) =>
      api("DELETE", path).catch((error) => {
        if (!has(error, missing!, "404")) throw error;
      });
    const dropFile = (name: string) => drop(`/systemfile/${part(name)}?args=filelocation:${part(folder)}`);
    const write = async (filename: string, text: string) => {
      const systemfile = { filename, filelocation: folder, filecontent: base64(text), fileencoding: "BASE64" };
      // There is no way to write over a file.
      await dropFile(filename);
      await api("POST", "/systemfile", { systemfile });
    };
    /** Everybody above it, each linked to the next. They lie there once for all certificates. */
    const link = async (name: string, chain: string) => {
      let below = name;
      for (const pem of pemsOf(chain)) {
        const above = authorityName(new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase());
        if (!(await pair(above))) {
          await write(`${above}.crt`, `${pem}\n`);
          await api("POST", "/sslcertkey", { sslcertkey: { certkey: above, cert: `${above}.crt` } }).catch((error) => {
            if (!has(error, exists!)) throw error;
          });
        }
        const now = (await pair(below))?.linkcertkeyname;
        if (now !== above) {
          if (now) await api("POST", "/sslcertkey?action=unlink", { sslcertkey: { certkey: below } });
          await api("POST", "/sslcertkey?action=link", { sslcertkey: { certkey: below, linkcertkeyname: above } });
        }
        below = above;
      }
    };
    const save = () => api("POST", "/nsconfig?action=save", { nsconfig: {} });
    return {
      async serving(last) {
        if (!server) return shown(await pair(base!));
        const all = await bound();
        const ours = all.find(({ certkeyname }) => certkeyname === last?.name);
        if (ours || sni) return ours && shown(await pair(ours.certkeyname));
        for (const { certkeyname } of all) {
          const found = await pair(certkeyname);
          // A virtual server shows one certificate for each kind of key.
          if (found && /ec/i.test(found.publickey ?? "rsa") === isCurve(keyKind)) return shown(found);
        }
        return;
      },
      async put(bundle, last) {
        const name = server ? nameOf(base, bundle) : base!;
        const file = nameOf(base, bundle);
        await write(`${file}.crt`, bundle.certificate);
        await write(`${file}.key`, bundle.key);
        const sslcertkey = { certkey: name, cert: `${file}.crt`, key: `${file}.key` };
        // The new one may be for other names. That is for us to know, and no reason to refuse it.
        if (await pair(name))
          await api("POST", "/sslcertkey?action=update", { sslcertkey: { ...sslcertkey, nodomaincheck: true } });
        else await api("POST", "/sslcertkey", { sslcertkey });
        await link(name, bundle.chain);
        if (!server) {
          await save();
          const old = last?.file;
          if (old && old !== file) for (const kind of ["crt", "key"]) await dropFile(`${old}.${kind}`);
        }
        return { name, file };
      },
      ...(server && {
        async use({ name }) {
          const isBound = (await bound()).some(({ certkeyname }) => certkeyname === name);
          const binding = { vservername: server, certkeyname: name, ...(sni && { snicert: true }) };
          if (!isBound) await api("PUT", "/sslvserver_sslcertkey_binding", { sslvserver_sslcertkey_binding: binding });
          await save();
        },
        async remove({ name, file }) {
          // The new one pushes the old one out by itself, except among those for names.
          if ((await bound()).some(({ certkeyname }) => certkeyname === name))
            await drop(
              `/sslvserver_sslcertkey_binding/${part(server)}?args=certkeyname:${part(String(name))}${sni ? ",snicert:true" : ""}`,
            );
          await drop(`/sslcertkey/${part(String(name))}`);
          for (const kind of ["crt", "key"]) await dropFile(`${file}.${kind}`);
          await save();
        },
      }),
    };
  },
  choices: {
    server: async ({ list }) =>
      named((await list<{ vservername: string }>("sslvserver")).map((one) => one.vservername)),
  },
});

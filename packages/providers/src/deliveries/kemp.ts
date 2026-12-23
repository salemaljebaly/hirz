import { X509Certificate } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, ProviderError, rest, slashless, trusting } from "../http";
import { pemsOf } from "../sync";
import { authorityName, base64, delivering, nameOf } from "./delivery";

const title = "Kemp LoadMaster";
type Listed = { cert?: One | One[] };
type One = { name: string };
type Service = {
  Index: number | string;
  NickName?: string;
  VSAddress?: string;
  VSPort?: string | number;
  SSLAcceleration?: string | boolean;
  CertFile?: string | string[];
};
/** Version 2 of its API has one address, and the command stands in the body. */
export function kempConnection({ url, apiKey, ca }: ConnectionSettings<"kemp">, send: Fetch) {
  const api = rest(title, slashless(url), {}, trusting(send, ca));
  const call = async <T = any>(cmd: string, fields: Record<string, unknown> = {}) => {
    const answer = await api<T & { status?: string; code?: number }>("POST", "/accessv2", {
      cmd,
      apikey: apiKey,
      ...fields,
    });
    if (answer?.status === "fail")
      throw new ProviderError(title, answer.code ?? 400, String(answer.code ?? "refused"), `${title} refused ${cmd}.`);
    return answer;
  };
  return {
    call,
    async check() {
      const { version } = await call<{ version?: string }>("get", { param: "version" });
      return version ? `LoadMaster ${version}` : title;
    },
  };
}
type Kemp = ReturnType<typeof kempConnection>;
const listOf = ({ cert }: Listed) => (cert ? [cert].flat() : []).map(({ name }) => name);
const filesOf = ({ CertFile = [] }: Service) =>
  [CertFile]
    .flat()
    .flatMap((one) => one.split(/\s+/))
    .filter(Boolean);

export const kempDelivery = delivering<Kemp, "kemp-loadmaster">("kemp-loadmaster", {
  to({ call }, { service, name: base }) {
    const vs = service && (/^\d+$/.test(service) ? Number(service) : service);
    const used = async () => filesOf(await call<Service>("showvs", { vs }));
    return {
      // It tells the names of its certificates and nothing else about them.
      async serving(last) {
        const names = vs ? await used() : listOf(await call<Listed>("listcert"));
        const ours = (vs ? last?.name : base) as string | undefined;
        if (ours && names.includes(ours)) return { name: ours, ours: !!last };
        return vs && names[0] ? { name: names[0] } : undefined;
      },
      async put(bundle) {
        const name = vs ? nameOf(base, bundle) : base!;
        const above = listOf(await call<Listed>("listintermediate"));
        for (const pem of pemsOf(bundle.chain)) {
          const cert = authorityName(new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase());
          if (!above.some((one) => one.replace(/\.pem$/, "") === cert))
            await call("addintermediate", { cert, data: base64(`${pem}\n`) });
        }
        const there = listOf(await call<Listed>("listcert")).includes(name);
        await call("addcert", {
          ...{ cert: name, replace: there ? "1" : "0" },
          data: base64(`${bundle.certificate.trim()}\n${bundle.key.trim()}\n`),
        });
        return { name };
      },
      ...(vs && {
        async use({ name }, old) {
          const gone = old.map((one) => one.name);
          const now = await used();
          // Those of others stay. Until now it showed one that it made itself, which has no name.
          const others = now.filter((one) => one !== name && !gone.includes(one) && !/^[0-9a-f]{32}$/.test(one));
          await call("modvs", { vs, SSLAcceleration: true, CertFile: [name, ...others].join(" ") });
        },
        async remove({ name }) {
          if (listOf(await call<Listed>("listcert")).includes(name as string)) await call("delcert", { cert: name });
        },
      }),
    };
  },
  choices: {
    service: async ({ call }) => {
      const { VS = [] } = await call<{ VS?: Service | Service[] }>("listvs");
      return [VS].flat().map(({ Index, NickName, VSAddress, VSPort }) => ({
        value: String(Index),
        label: [NickName, `${VSAddress}:${VSPort}`].filter(Boolean).join(", "),
      }));
    },
  },
});

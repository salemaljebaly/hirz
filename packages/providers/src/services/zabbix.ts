import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, ProviderError, rest, slashless } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function zabbixConnection({ url, token }: ConnectionSettings<"zabbix">, send: Fetch) {
  const api = rest("Zabbix", slashless(url), { ...bearer(token), "content-type": "application/json-rpc" }, send);
  const call = async <T = any>(method: string, params: unknown): Promise<T> => {
    type Answer = { result: T; error?: { code: number; data?: string } };
    const { result, error } = await api<Answer>("POST", "/api_jsonrpc.php", { jsonrpc: "2.0", method, params, id: 1 });
    if (!error) return result;
    const denied = /not authori[sz]ed|re-login|no permissions|expired/i.test(error.data ?? "");
    throw new ProviderError("Zabbix", denied ? 401 : 400, String(error.code), `Zabbix refused: ${error.code}.`);
  };
  return {
    call,
    async check() {
      await call("host.get", { limit: 1, output: ["hostid"] });
      return new URL(url).host;
    },
  };
}
type Zabbix = ReturnType<typeof zabbixConnection>;
type Macro = { hostmacroid?: string; globalmacroid?: string; macro: string; value?: string; type: string };

export const zabbixSync = syncing<Zabbix, "zabbix">("zabbix", {
  place({ call }, { host, hidden }) {
    const [id, end] = host ? (["hostmacroid", ""] as const) : (["globalmacroid", "global"] as const);
    const type = hidden ? "1" : "0";
    return {
      read: async () =>
        (
          await call<Macro[]>("usermacro.get", {
            output: "extend",
            ...(host ? { hostids: host } : { globalmacro: true }),
          })
        )
          // {$NAME}. A macro with a context, {$NAME:context}, is another one.
          .flatMap((one) => {
            const name = /^\{\$([A-Z0-9_.]+)\}$/.exec(one.macro)?.[1];
            return name ? [{ key: name, ref: one[id]!, value: one.type === "1" ? undefined : one.value }] : [];
          }),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? call(`usermacro.update${end}`, { [id]: was.ref, value, type })
            : call(`usermacro.create${end}`, { macro: `{$${key}}`, value, type, ...(host && { hostid: host }) }),
        remove: ({ ref }) => call(`usermacro.delete${end}`, [ref]),
      }),
    };
  },
  choices: {
    host: async ({ call }) =>
      (await call<{ hostid: string; name: string }[]>("host.get", { output: ["hostid", "name"] })).map(
        ({ hostid, name }): Choice => ({ value: hostid, label: name }),
      ),
  },
});

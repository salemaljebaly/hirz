import { orNone, ProviderError, part } from "../http";
import { type Chef, closeBag, isBox, openBag } from "../services/chef";
import { named } from "../sync";
import { delivering } from "./delivery";

export const chefDelivery = delivering<Chef, "chef">("chef", {
  to({ api, bagKey }, { bag, item, encrypted, certificateField, chainField, keyField }) {
    const base = `/data/${part(bag)}`;
    const read = () => orNone(api<Record<string, unknown>>("GET", `${base}/${part(item)}`));
    const needKey = () => {
      if (bagKey) return bagKey;
      throw new ProviderError("Chef", 400, "no_secret", "The connection has no shared secret for encrypted data bags.");
    };
    return {
      async serving() {
        const value = (await read())?.[certificateField];
        if (!value) return;
        try {
          return { pem: isBox(value) ? openBag(needKey(), value) : String(value) };
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          throw new ProviderError("Chef", 400, "wrong_secret", "The shared secret does not open this data bag.");
        }
      },
      async put({ certificate, chain, key }) {
        const close = (text: string) => (encrypted ? closeBag(needKey(), text) : text);
        const before = await read();
        const { chef_type: _, data_bag: __, ...others } = before ?? {};
        const body = {
          ...others,
          id: item,
          [certificateField]: close(certificate),
          [chainField]: close(chain),
          [keyField]: close(key),
        };
        await (before ? api("PUT", `${base}/${part(item)}`, body) : api("POST", base, body));
        return { bag, item };
      },
    };
  },
  choices: { bag: async ({ bags }) => named(await bags()) },
});

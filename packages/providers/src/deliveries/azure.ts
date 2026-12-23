import { orNone, ProviderError } from "../http";
import { type Azure, vaultOf } from "../services/azure";
import { delivering } from "./delivery";

const isTaken = (error: unknown) => error instanceof ProviderError && error.status === 409;
export const keyVaultDelivery = delivering<Azure, "azure-key-vault">("azure-key-vault", {
  to(azure, { vault, name }) {
    const { api, version } = vaultOf(azure, vault);
    const at = `/certificates/${name}`;
    return {
      async serving() {
        const found = await orNone(api<{ cer?: string }>("GET", `${at}?${version}`));
        if (!found?.cer) return;
        return { name, pem: `-----BEGIN CERTIFICATE-----\n${found.cer}\n-----END CERTIFICATE-----\n` };
      },
      // The versions before it stay in the vault. Whoever reads without naming one gets the new one.
      async put(bundle) {
        const body = {
          value: await bundle.pfx(""),
          policy: { secret_props: { contentType: "application/x-pkcs12" } },
          attributes: { enabled: true },
          tags: { "managed-by": "hirz" },
        };
        const bring = () => api<{ id: string }>("POST", `${at}/import?${version}`, body);
        try {
          return { id: (await bring()).id };
        } catch (error) {
          // A deleted certificate keeps its name for some time, and can be brought back.
          if (!isTaken(error)) throw error;
          await orNone(api("POST", `/deletedcertificates/${name}/recover?${version}`));
          for (let i = 0; ; i++) {
            await Bun.sleep(1000);
            try {
              return { id: (await bring()).id };
            } catch (again) {
              if (!isTaken(again) || i === 20) throw again;
            }
          }
        }
      },
    };
  },
});

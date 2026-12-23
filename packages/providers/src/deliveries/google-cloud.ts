import { orNone, ProviderError, part } from "../http";
import type { Google } from "../services/google-cloud";
import { delivering, until, whole } from "./delivery";

const title = "Google Cloud";
type Operation = { name: string; done?: boolean; error?: { code?: number; message?: string } };
type There = { pemCertificate?: string; expireTime?: string; managed?: unknown };
export const googleDelivery = delivering<Google, "gcp-certificate-manager">("gcp-certificate-manager", {
  to(google, { project = google.project, location, name, scope }) {
    const api = google.service("https://certificatemanager.googleapis.com/v1");
    const base = `/projects/${part(project)}/locations/${part(location)}/certificates`;
    const read = () => orNone(api<There>("GET", `${base}/${name}`));
    return {
      async serving() {
        const found = await read();
        return found && { name, pem: found.pemCertificate };
      },
      async put(bundle) {
        const before = await read();
        if (before?.managed)
          throw new ProviderError(title, 409, "taken", "Google itself renews the certificate of this name.");
        const selfManaged = { pemCertificate: whole(bundle), pemPrivateKey: bundle.key };
        const started = await (before
          ? api<Operation>("PATCH", `${base}/${name}?updateMask=selfManaged`, { selfManaged })
          : api<Operation>("POST", `${base}?certificateId=${name}`, {
              ...{ selfManaged, labels: { "managed-by": "hirz" } },
              ...(scope !== "DEFAULT" && { scope }),
            }));
        const done = await until(title, 120, async () => {
          const now = started.done ? started : await api<Operation>("GET", `/${started.name}`);
          return now.done ? now : undefined;
        });
        if (done.error)
          throw new ProviderError(title, 400, String(done.error.code ?? "refused"), `${title} did not take it.`);
        return { name };
      },
    };
  },
});

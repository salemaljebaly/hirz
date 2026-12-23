import { issuing, rotating } from "../credentials";
import { orNone, ProviderError, part } from "../http";
import { type Azure, graph } from "../services/azure";
import { type Choice, pages } from "../sync";

type Secret = { keyId: string; displayName: string | null };
/** Client secrets of one application. */
function secretsOf(service: Azure, app: string) {
  const api = service.service(`${graph}/v1.0`, graph);
  const at = `/applications/${part(app)}`;
  const read = () =>
    api<{ appId: string; passwordCredentials: Secret[] }>("GET", `${at}?$select=appId,passwordCredentials`);
  return {
    find: async (name: string) =>
      (await read()).passwordCredentials.filter((one) => one.displayName === name).map(({ keyId }) => ({ keyId })),
    async make(name: string, until: Date) {
      const passwordCredential = { displayName: name, endDateTime: until.toISOString() };
      const { keyId, secretText } = await api("POST", `${at}/addPassword`, { passwordCredential });
      const { appId } = await read();
      return { handle: { keyId: String(keyId) }, clientId: appId, clientSecret: String(secretText) };
    },
    remove: (keyId: unknown) =>
      api("POST", `${at}/removePassword`, { keyId }).catch((error) => {
        // It says 400 when there is no such secret, and 404 when the whole application is gone.
        if (!(error instanceof ProviderError && (error.status === 404 || /BadRequest|NotFound/i.test(error.code))))
          throw error;
      }),
  };
}
const apps = async (service: Azure): Promise<Choice[]> => {
  const api = service.service(`${graph}/v1.0`, graph);
  const all = await pages<{ id: string; displayName: string }, string>(
    async (next = "/applications?$select=id,displayName&$top=999") => {
      const answer = await api("GET", next);
      return { items: answer.value, next: answer["@odata.nextLink"] };
    },
  );
  return all.map(({ id, displayName }) => ({ value: id, label: displayName }));
};

export const entraDynamic = issuing<Azure, "azure-entra-id">("azure-entra-id", {
  issuer(service, { app }) {
    const { make, find, remove } = secretsOf(service, app);
    return {
      async issue({ name, until }) {
        const { handle, clientId, clientSecret } = await make(name, until);
        return { handle, fields: { tenantId: service.tenant, clientId, clientSecret } };
      },
      async remove({ name, handle }) {
        for (const { keyId } of handle ? [handle] : ((await orNone(find(name))) ?? [])) await remove(keyId);
      },
    };
  },
  choices: { app: apps },
});
const longest = 2 * 365 * 86_400_000;
export const entraRotation = rotating<Azure, "azure-client-secret">("azure-client-secret", {
  rotor(service, { app }) {
    const { make, find, remove } = secretsOf(service, app);
    return {
      how: "keys",
      find,
      async make(name) {
        const { handle, clientId, clientSecret } = await make(name, new Date(Date.now() + longest));
        return { handle, fields: { clientId, clientSecret } };
      },
      check: ({ clientId = "", clientSecret = "" }) => service.signIn(clientId, clientSecret),
      remove: ({ keyId }) => remove(keyId),
    };
  },
  choices: { app: apps },
});

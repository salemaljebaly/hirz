import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, ProviderError, rest } from "../http";
import { base64, delivering, isCurve, whole } from "./delivery";

const title = "Imperva";
type Answer = { res: number | string; res_message?: string };
/** Everything is a form, and every answer says 200. What went wrong is a number inside. */
export function impervaConnection({ apiId, apiKey }: ConnectionSettings<"imperva">, send: Fetch) {
  const api = rest(title, "https://my.imperva.com/api/prov/v1", { "x-api-id": apiId, "x-api-key": apiKey }, send);
  const call = async <T>(path: string, fields: Record<string, string> = {}) => {
    const answer = await api<Answer & T>("POST", path, new URLSearchParams(fields));
    const code = Number(answer.res);
    if (code === 0) return answer;
    if (code === 9411)
      throw new ProviderError(title, 401, "9411", `${title} refused: it does not accept the credential.`);
    if (code === 9413 || code === 9403)
      throw new ProviderError(
        title,
        403,
        String(code),
        `${title} refused: the credential may not do this, or there is no such website.`,
      );
    throw new ProviderError(
      title,
      [1, 4, 3015].includes(code) ? 503 : 400,
      String(code),
      `${title} refused: ${answer.res_message?.slice(0, 200) ?? code} (${code}).`,
    );
  };
  return {
    call,
    async check() {
      const { account } = await call<{ account?: { account_name?: string } }>("/account");
      return account?.account_name ?? apiId;
    },
  };
}
type Imperva = ReturnType<typeof impervaConnection>;
type Status = { ssl?: { custom_certificate?: { active?: boolean; expirationDate?: number } } };
export const impervaDelivery = delivering<Imperva, "imperva">("imperva", {
  to: ({ call }, { site }) => ({
    async serving() {
      const { ssl } = await call<Status>("/sites/status", { site_id: site });
      const { active, expirationDate } = ssl?.custom_certificate ?? {};
      return active ? { endsAt: expirationDate ? new Date(expirationDate) : undefined } : undefined;
    },
    // A website has room for one RSA and one ECC certificate, and the new one takes the place of its kind.
    async put(bundle) {
      await call("/sites/customCertificate/upload", {
        site_id: site,
        certificate: base64(whole(bundle)),
        private_key: base64(bundle.key),
        auth_type: isCurve(bundle.keyKind) ? "ECC" : "RSA",
      });
      return { site };
    },
  }),
});

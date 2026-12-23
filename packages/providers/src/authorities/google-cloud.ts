import { orNone, ProviderError, part } from "../http";
import type { Google } from "../services/google-cloud";
import { named, pages } from "../sync";
import { already, loud, type Orders, ordering, type Progress, pemsIn } from "./authority";

const base = "https://privateca.googleapis.com/v1";
type Made = { pemCertificate?: string; pemCertificateChain?: string[] };
const last = (name: string) => name.split("/").at(-1)!;
const has = (status: number) => (error: ProviderError) => error.status === status;

/** The certificate has the name that we give it, so the same one cannot be made twice. */
export const casOrders = ordering<Google, "gcp-cas">("gcp-cas", {
  orders(google, { project = google.project, location, pool, authority }): Orders {
    const api = google.service(base);
    const place = `/projects/${part(project)}/locations/${part(location)}/caPools/${part(pool)}/certificates`;
    const nameOf = (token: string) => `hirz-${token}`;
    const outcome = (made: Made): Progress => {
      const reference = {};
      const pems = [made.pemCertificate ?? "", ...(made.pemCertificateChain ?? [])].flatMap(pemsIn);
      return pems.length ? { state: "done", reference, pems } : { state: "waiting", reference, soon: true };
    };
    const get = async (token: string) => outcome(await api<Made>("GET", `${place}/${nameOf(token)}`));
    return {
      async order({ token, request, days }) {
        const more = authority ? `&issuingCertificateAuthorityId=${part(authority)}` : "";
        const wish = { pemCsr: request, lifetime: `${days * 86_400}s`, labels: { "made-by": "hirz" } };
        return outcome(await api<Made>("POST", `${place}?certificateId=${nameOf(token)}${more}`, wish));
      },
      find: ({ token }) => orNone(get(token)),
      look: ({ token }) => get(token),
      revoke: ({ token }, reason) =>
        already(
          api("POST", `${place}/${nameOf(token)}:revoke`, {
            reason: reason === "unspecified" ? "REVOCATION_REASON_UNSPECIFIED" : loud(reason),
          }),
          has(400),
        ).then(async () => {
          // That it was revoked before and that it refuses have the same number.
          const made = await api<{ revocationDetails?: object }>("GET", `${place}/${nameOf(token)}`);
          if (!made.revocationDetails)
            throw new ProviderError("Google Cloud", 400, "not_revoked", "Google Cloud did not revoke it.");
        }),
    };
  },
  choices: {
    location: async (google, { project = google.project }) => {
      const all = await pages<{ locationId: string }, string>(async (page) => {
        const next = page ? `&pageToken=${part(page)}` : "";
        const answer = await google.service(base)("GET", `/projects/${part(project)}/locations?pageSize=100${next}`);
        return { items: answer.locations ?? [], next: answer.nextPageToken };
      });
      return named(all.map(({ locationId }) => locationId));
    },
    pool: async (google, { project = google.project, location }) => {
      if (!location) return [];
      const at = `/projects/${part(project)}/locations/${part(location)}/caPools`;
      const all = await pages<{ name: string }, string>(async (page) => {
        const answer = await google.service(base)("GET", `${at}?pageSize=100${page ? `&pageToken=${part(page)}` : ""}`);
        return { items: answer.caPools ?? [], next: answer.nextPageToken };
      });
      return named(all.map(({ name }) => last(name)));
    },
  },
});

import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, graphql, rest, slashless } from "../http";
import { loud, type Orders, ordering, type Progress, pemsIn, sameRequest } from "./authority";

const title = "CyberArk Certificate Manager";
export function venafiConnection({ apiKey, url }: ConnectionSettings<"venafi">, send: Fetch) {
  const api = rest(title, slashless(url), { "tppl-api-key": apiKey }, send);
  return {
    api,
    async check() {
      const { user, company } = await api("GET", "/v1/useraccounts");
      return (company?.name ?? user?.username ?? "") as string;
    },
  };
}
type Venafi = ReturnType<typeof venafiConnection>;
type Wish = {
  id: string;
  status: string;
  certificateIds?: string[];
  certificateSigningRequest?: string;
  creationDate: string;
  errorInformation?: { message?: string };
};
const requests = "/outagedetection/v1/certificaterequests";
const contents = "/outagedetection/v1/certificates";
const text = (response: Response) => response.text();
const sha1 = (pem: string) =>
  new Bun.CryptoHasher("sha1")
    .update(Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64"))
    .digest("hex")
    .toUpperCase();

export const venafiOrders = ordering<Venafi, "venafi">("venafi", {
  orders({ api }, { application, template }): Orders {
    const outcome = (one: Wish): Progress => ({ state: "waiting", reference: { request: one.id }, soon: true });
    return {
      async order({ request, days }) {
        const { certificateRequests } = await api<{ certificateRequests: [Wish] }>("POST", requests, {
          ...{ isVaaSGenerated: false, certificateSigningRequest: request, validityPeriod: `P${days}D` },
          ...{ applicationId: application, certificateIssuingTemplateId: template },
          apiClientInformation: { type: "Hirz", identifier: "hirz" },
        });
        return outcome(certificateRequests[0]);
      },
      async find({ request, since }) {
        // The newest first, and nothing from before we asked.
        const pageSize = 100;
        for (let pageNumber = 0; pageNumber < 50; pageNumber++) {
          const { certificateRequests = [] } = await api<{ certificateRequests?: Wish[] }>(
            "POST",
            "/outagedetection/v1/certificaterequestssearch",
            {
              expression: {
                operands: [{ field: "applicationId", operator: "EQ", value: application }],
                operator: "AND",
              },
              ordering: { orders: [{ direction: "DESC", field: "creationDate" }] },
              paging: { pageNumber, pageSize },
            },
          );
          const found = certificateRequests.find((one) => sameRequest(one.certificateSigningRequest, request));
          if (found) return outcome(found);
          const oldest = certificateRequests.at(-1);
          if (certificateRequests.length < pageSize || Date.parse(oldest!.creationDate) < since.getTime() - 300_000)
            return;
        }
        return;
      },
      async look(_, reference): Promise<Progress> {
        const one = await api<Wish>("GET", `${requests}/${reference.request}`);
        const [certificate] = one.certificateIds ?? [];
        if (one.status === "ISSUED" && certificate) {
          const pem = await api(
            "GET",
            `${contents}/${certificate}/contents?format=PEM&chainOrder=EE_FIRST`,
            undefined,
            {
              headers: { accept: "text/plain" },
              read: text,
            },
          );
          return { state: "done", reference: { ...reference, certificate }, pems: pemsIn(pem) };
        }
        if (["REJECTED", "REJECTED_APPROVAL", "CANCELLED", "FAILED", "DELETED", "REVOKED"].includes(one.status))
          return {
            state: "refused",
            problem: `${title} refused: ${one.errorInformation?.message?.slice(0, 300) ?? one.status}`,
          };
        const waits = one.status.includes("APPROVAL");
        return {
          ...{ state: "waiting", reference, soon: !waits },
          ...(waits && { says: `Somebody has to approve it in ${title}.` }),
        };
      },
      async revoke({ pem, reference }, reason) {
        const change = `mutation revoke($fingerprint: ID!, $reason: RevocationReason!) {
          revokeCertificate(fingerprint: $fingerprint, revocationReason: $reason) { id }
        }`;
        try {
          const wish = { fingerprint: sha1(pem), reason: loud(reason) };
          await graphql(title, api, "/graphql")(change, wish);
        } catch (error) {
          const { status } = await api<Wish>("GET", `${requests}/${reference.request}`);
          if (status !== "REVOKED") throw error;
        }
      },
    };
  },
  choices: {
    application: async ({ api }) => {
      const { applications = [] } = await api("GET", "/outagedetection/v1/applications");
      return applications.map(({ id, name }: { id: string; name: string }) => ({ value: id, label: name }));
    },
    template: async ({ api }, { application }) => {
      const { certificateIssuingTemplates = [] } = await api("GET", "/v1/certificateissuingtemplates");
      const allowed = application && (await api("GET", `/outagedetection/v1/applications/${application}`));
      const ids = allowed && Object.values(allowed.certificateIssuingTemplateAliasIdMap ?? {});
      return certificateIssuingTemplates
        .filter(({ id }: { id: string }) => !ids || ids.includes(id))
        .map(({ id, name }: { id: string; name: string }) => ({ value: id, label: name }));
    },
  },
});

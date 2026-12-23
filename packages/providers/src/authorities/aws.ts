import { createPrivateKey, randomBytes } from "node:crypto";
import { ProviderError } from "../http";
import type { AwsService } from "../services/aws";
import { pages } from "../sync";
import { already, loud, type Orders, ordering, type Progress, pemsIn, untold } from "./authority";

const isCode =
  (...codes: string[]) =>
  (error: unknown) =>
    error instanceof ProviderError && codes.some((code) => error.code.includes(code));
const orElse =
  <T>(is: (error: unknown) => boolean, answer: T) =>
  (error: unknown) => {
    if (is(error)) return answer;
    throw error;
  };

type Asked = { Status: string; FailureReason?: string; DomainValidationOptions?: Validation[] };
type Validation = {
  ValidationStatus?: string;
  ResourceRecord?: { Name: string; Type: "CNAME"; Value: string };
};
const algorithms: Record<string, string> = {
  "rsa-2048": "RSA_2048",
  "ecdsa-p256": "EC_prime256v1",
  "ecdsa-p384": "EC_secp384r1",
};
const tag = "hirz-order";
/** Certificates that everybody trusts. AWS makes the key, and gives it away once it has a password. */
export const acmOrders = ordering<AwsService, "aws-acm">("aws-acm", {
  orders(service, { region }): Orders {
    const api = service.service("acm", region ?? service.region);
    const call = <T = any>(action: string, body: object) => api.json<T>(`CertificateManager.${action}`, body);
    return {
      async order({ token, names, keyKind }) {
        const [DomainName, ...others] = names;
        const { CertificateArn } = await call("RequestCertificate", {
          DomainName,
          ...(others.length && { SubjectAlternativeNames: names }),
          ...{ ValidationMethod: "DNS", KeyAlgorithm: algorithms[keyKind], IdempotencyToken: token },
          Options: { Export: "ENABLED" },
          Tags: [{ Key: tag, Value: token }],
        });
        return { state: "waiting", reference: { arn: CertificateArn }, soon: true };
      },
      async find({ token, names }) {
        type Summary = { CertificateArn: string; DomainName: string };
        const all = await pages<Summary, string>(async (NextToken) => {
          const answer = await call("ListCertificates", {
            ...{ MaxItems: 1000, Includes: { keyTypes: Object.values(algorithms) } },
            ...(NextToken && { NextToken }),
          });
          return { items: answer.CertificateSummaryList ?? [], next: answer.NextToken };
        });
        for (const { CertificateArn, DomainName } of all) {
          if (DomainName !== names[0]) continue;
          const { Tags = [] } = await call("ListTagsForCertificate", { CertificateArn });
          if (Tags.some((one: { Key: string; Value?: string }) => one.Key === tag && one.Value === token))
            return { state: "waiting", reference: { arn: CertificateArn }, soon: true };
        }
        return;
      },
      async look(_, reference, publish): Promise<Progress> {
        const { arn: CertificateArn } = reference;
        const { Certificate } = await call<{ Certificate: Asked }>("DescribeCertificate", { CertificateArn });
        const { Status, FailureReason, DomainValidationOptions = [] } = Certificate;
        if (Status === "ISSUED") {
          const password = randomBytes(24).toString("base64url");
          const made = await call("ExportCertificate", {
            CertificateArn,
            Passphrase: Buffer.from(password).toString("base64"),
          });
          const key = createPrivateKey({ key: made.PrivateKey, passphrase: password });
          return {
            ...{ state: "done", reference },
            pems: pemsIn(`${made.Certificate}\n${made.CertificateChain ?? ""}`),
            key: key.export({ type: "pkcs8", format: "pem" }) as string,
          };
        }
        if (Status !== "PENDING_VALIDATION")
          return { state: "refused", problem: `AWS refused: ${FailureReason ?? Status}.` };
        const open = DomainValidationOptions.filter((one) => one.ValidationStatus !== "SUCCESS");
        // AWS thinks of the records some seconds after it was asked.
        if (open.some((one) => !one.ResourceRecord)) return { state: "waiting", reference, soon: true };
        const records = open.map(({ ResourceRecord: one }) => ({
          ...{ name: one!.Name.replace(/\.$/, ""), type: one!.Type, value: one!.Value.replace(/\.$/, "") },
          // One record is good for every certificate of a name in this account.
          keep: true,
        }));
        await publish([...new Map(records.map((one) => [one.name, one])).values()]);
        return { state: "waiting", reference };
      },
      async cancel({ arn: CertificateArn }) {
        const { Certificate } = await call<{ Certificate: Asked }>("DescribeCertificate", { CertificateArn });
        if (Certificate.Status === "ISSUED") return false;
        await call("DeleteCertificate", { CertificateArn });
        return true;
      },
      revoke: ({ reference }, reason) =>
        call("RevokeCertificate", { CertificateArn: reference.arn, RevocationReason: loud(reason) }).catch(
          async (error) => {
            const { Certificate } = await call("DescribeCertificate", { CertificateArn: reference.arn });
            if (Certificate.Status !== "REVOKED") throw error;
          },
        ),
    };
  },
});

const templates: Record<string, string> = {
  "client,server": "EndEntityCertificate",
  server: "EndEntityServerAuthCertificate",
  client: "EndEntityClientAuthCertificate",
  code: "CodeSigningCertificate",
};
/** AWS keeps a token in mind for five minutes. A little less, because clocks differ. */
const remembered = 4 * 60_000;
export const pcaOrders = ordering<AwsService, "aws-pca">("aws-pca", {
  orders(service, { region, authority: CertificateAuthorityArn }): Orders {
    const api = service.service("acm-pca", region ?? service.region);
    const call = <T = any>(action: string, body: object) =>
      api.json<T>(`ACMPrivateCA.${action}`, { CertificateAuthorityArn, ...body });
    const partition = CertificateAuthorityArn.split(":")[1];
    const order: Orders["order"] = async ({ token, request, days, usages }) => {
      const template = templates[[...usages].sort().join()];
      if (!template)
        return { state: "refused", problem: "AWS signs either for servers and clients or for code, and not for both." };
      const { CertificateAuthority } = await call("DescribeCertificateAuthority", {});
      const { CertificateArn } = await call("IssueCertificate", {
        Csr: Buffer.from(request!).toString("base64"),
        SigningAlgorithm: CertificateAuthority.CertificateAuthorityConfiguration.SigningAlgorithm,
        TemplateArn: `arn:${partition}:acm-pca:::template/${template}/V1`,
        Validity: { Type: "DAYS", Value: days },
        IdempotencyToken: token,
      });
      return { state: "waiting", reference: { arn: CertificateArn }, soon: true };
    };
    return {
      order,
      // It has no list of what it has signed. With the same token it answers the same again, for a while.
      async find(wish) {
        if (Date.now() - wish.since.getTime() > remembered) throw untold("AWS");
        return order(wish);
      },
      async look(_, reference) {
        const waiting = isCode("RequestInProgress");
        const made = await call("GetCertificate", { CertificateArn: reference.arn }).catch(orElse(waiting, undefined));
        if (!made) return { state: "waiting", reference, soon: true };
        return { state: "done", reference, pems: pemsIn(`${made.Certificate}\n${made.CertificateChain ?? ""}`) };
      },
      revoke: ({ serial }, reason) =>
        already(
          call("RevokeCertificate", {
            CertificateSerial: serial.match(/../g)!.join(":"),
            RevocationReason: loud(reason),
          }),
          isCode("RequestAlreadyProcessed"),
        ),
    };
  },
  choices: {
    authority: async (service, { region }) => {
      const api = service.service("acm-pca", region ?? service.region);
      type One = {
        Arn: string;
        Status: string;
        CertificateAuthorityConfiguration: { Subject?: { CommonName?: string } };
      };
      const all = await pages<One, string>(async (NextToken) => {
        const answer = await api.json<{ CertificateAuthorities?: One[]; NextToken?: string }>(
          "ACMPrivateCA.ListCertificateAuthorities",
          NextToken ? { NextToken } : {},
        );
        return { items: answer.CertificateAuthorities ?? [], next: answer.NextToken };
      });
      return all
        .filter(({ Status }) => Status === "ACTIVE")
        .map(({ Arn, CertificateAuthorityConfiguration: { Subject } }) => ({
          value: Arn,
          label: Subject?.CommonName ?? Arn,
        }));
    },
  },
});

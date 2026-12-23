import { ProviderError } from "../http";
import { every } from "../identities/aws";
import { type AwsService, isGone, readObject } from "../services/aws";
import { pages } from "../sync";
import { type Bundle, base64, delivering, noKeyLike, type Shown } from "./delivery";

const tag = "hirz-delivery";
const kinds: Record<string, string> = {
  "rsa-2048": "RSA_2048",
  "rsa-3072": "RSA_3072",
  "rsa-4096": "RSA_4096",
  "ecdsa-p256": "EC_prime256v1",
  "ecdsa-p384": "EC_secp384r1",
};
type Summary = { CertificateArn: string; DomainName?: string; Type?: string; NotAfter?: number };
type Tag = { Key: string; Value?: string };
/** The certificates of one region. */
function certificatesAt(service: AwsService, region: string) {
  const api = service.service("acm", region);
  const call = <T = any>(action: string, body: object) => api.json<T>(`CertificateManager.${action}`, body);
  const list = () =>
    pages<Summary, string>(async (NextToken) => {
      const answer = await call("ListCertificates", {
        ...{ MaxItems: 1000, Includes: { keyTypes: Object.values(kinds) } },
        ...(NextToken && { NextToken }),
      });
      return { items: answer.CertificateSummaryList ?? [], next: answer.NextToken };
    });
  return {
    list,
    async shown(arn: string): Promise<Shown | undefined> {
      const found = await call("GetCertificate", { CertificateArn: arn }).catch((error) => {
        if (!isGone(error)) throw error;
      });
      return found && { name: arn, pem: found.Certificate };
    },
    /** The one that was brought before, when the answer got lost. */
    async find(mark: string, { endsAt }: Bundle) {
      for (const { CertificateArn, NotAfter } of await list()) {
        if (NotAfter && Math.abs(NotAfter * 1000 - endsAt.getTime()) > 2000) continue;
        const { Tags = [] } = await call<{ Tags?: Tag[] }>("ListTagsForCertificate", { CertificateArn });
        if (Tags.some(({ Key, Value }) => Key === tag && Value === mark)) return CertificateArn;
      }
      return;
    },
    async bring({ certificate, chain, key, keyKind }: Bundle, how: { arn: string } | { mark: string }) {
      const isNew = "mark" in how;
      if (!isNew) {
        const { Certificate } = await call("DescribeCertificate", { CertificateArn: how.arn });
        const there = String(Certificate.KeyAlgorithm ?? "").replaceAll("-", "_");
        if (there && there !== kinds[keyKind]) throw noKeyLike("AWS", there);
      }
      const { CertificateArn } = await call<{ CertificateArn: string }>("ImportCertificate", {
        Certificate: base64(certificate),
        PrivateKey: base64(key),
        ...(chain && { CertificateChain: base64(chain) }),
        ...(isNew ? { Tags: [{ Key: tag, Value: how.mark }] } : { CertificateArn: how.arn }),
      });
      return CertificateArn;
    },
    drop: (arn: string) =>
      call("DeleteCertificate", { CertificateArn: arn }).catch((error) => {
        if (!isGone(error)) throw error;
      }),
  };
}

export const acmDelivery = delivering<AwsService, "aws-certificate-manager">("aws-certificate-manager", {
  to(service, { region = service.region, arn }, { id }) {
    const there = certificatesAt(service, region);
    const own = (last: { arn?: unknown } | undefined) => arn ?? (last?.arn as string | undefined);
    return {
      async serving(last) {
        const at = own(last);
        return at ? there.shown(at) : undefined;
      },
      async put(bundle, last) {
        const known = own(last);
        const at = known && (known === arn || (await there.shown(known))) ? known : await there.find(id, bundle);
        return { arn: await there.bring(bundle, at ? { arn: at } : { mark: id }) };
      },
    };
  },
  choices: {
    arn: async (service, { region = service.region }) =>
      (await certificatesAt(service, region).list())
        .filter(({ Type }) => !Type || Type === "IMPORTED")
        .map(({ CertificateArn, DomainName }) => ({
          value: CertificateArn,
          label: `${DomainName ?? "?"} (${CertificateArn.split("/").at(-1)!.slice(0, 8)})`,
        })),
  },
});

const balancers = (service: AwsService, region: string) => {
  const api = service.service("elasticloadbalancing", region);
  return (action: string, fields: Record<string, string>) => api.form(action, "2015-12-01", fields);
};
export const elbDelivery = delivering<AwsService, "aws-elastic-load-balancer">("aws-elastic-load-balancer", {
  to(service, { region = service.region, listener: ListenerArn, extra }, { id }) {
    const there = certificatesAt(service, region);
    const call = balancers(service, region);
    const one = (arn: unknown) => ({ ListenerArn, "Certificates.member.1.CertificateArn": String(arn) });
    const shown = async (arn: string | undefined): Promise<Shown | undefined> => {
      if (!arn) return;
      // An old account may use one that lies in IAM, and that one does not show itself.
      return arn.includes(":acm:") ? await there.shown(arn) : { name: arn };
    };
    return {
      async serving(last) {
        if (!extra)
          return shown(
            every(await call("DescribeListeners", { "ListenerArns.member.1": ListenerArn }), "CertificateArn")[0],
          );
        const all = await pages<string, string>(async (Marker) => {
          const xml = await call("DescribeListenerCertificates", { ListenerArn, ...(Marker && { Marker }) });
          return { items: every(xml, "CertificateArn"), next: every(xml, "NextMarker")[0] };
        });
        return last && all.includes(last.arn as string) ? shown(last.arn as string) : undefined;
      },
      async put(bundle) {
        const mark = `${id}/${bundle.version}`;
        return { arn: (await there.find(mark, bundle)) ?? (await there.bring(bundle, { mark })) };
      },
      use: ({ arn }) => call(extra ? "AddListenerCertificates" : "ModifyListener", one(arn)),
      async remove({ arn }) {
        if (extra) await call("RemoveListenerCertificates", one(arn));
        await there.drop(arn as string);
      },
    };
  },
  choices: {
    loadBalancer: async (service, { region = service.region }) => {
      const all = await pages<{ value: string; label: string }, string>(async (Marker) => {
        const xml = await balancers(service, region)("DescribeLoadBalancers", Marker ? { Marker } : {});
        const names = every(xml, "LoadBalancerName");
        return {
          items: every(xml, "LoadBalancerArn").map((value, i) => ({ value, label: names[i] ?? value })),
          next: every(xml, "NextMarker")[0],
        };
      });
      return all;
    },
    listener: async (service, { region = service.region, loadBalancer }) => {
      if (!loadBalancer) return [];
      const xml = await balancers(service, region)("DescribeListeners", { LoadBalancerArn: loadBalancer });
      // Lists inside of a listener have members of their own.
      const flat = xml.replace(/<(DefaultActions|Certificates|AlpnPolicy)>[\s\S]*?<\/\1>/g, "");
      return flat.split("</member>").flatMap((one) => {
        const [arn, kind, port] = ["ListenerArn", "Protocol", "Port"].map((name) => every(one, name)[0]);
        return arn && (kind === "HTTPS" || kind === "TLS") ? [{ value: arn, label: `${kind} ${port}` }] : [];
      });
    },
  },
});

export const awsSecretDelivery = delivering<AwsService, "aws-secrets-manager">("aws-secrets-manager", {
  to(service, { region = service.region, secret, key, certificateField, chainField, keyField }) {
    const api = service.service("secretsmanager", region);
    const call = <T = any>(action: string, body: object) => api.json<T>(`secretsmanager.${action}`, body);
    const read = async () => {
      try {
        return readObject((await call("GetSecretValue", { SecretId: secret })).SecretString ?? "{}");
      } catch (error) {
        if (isGone(error) || (error instanceof ProviderError && error.code === "InvalidRequestException")) return;
        throw error;
      }
    };
    return {
      async serving() {
        const pem = (await read())?.[certificateField];
        return pem ? { pem } : undefined;
      },
      async put(bundle) {
        const before = await read();
        const SecretString = JSON.stringify({
          ...before,
          [certificateField]: bundle.certificate,
          [chainField]: bundle.chain,
          [keyField]: bundle.key,
        });
        const ClientRequestToken = crypto.randomUUID();
        const change = () => call("PutSecretValue", { SecretId: secret, SecretString, ClientRequestToken });
        if (before) await change();
        else
          try {
            await call("CreateSecret", {
              Name: secret,
              SecretString,
              ClientRequestToken,
              ...(key && { KmsKeyId: key }),
            });
          } catch (error) {
            // A deleted secret keeps its name for some days, and can be brought back.
            if (!(error instanceof ProviderError) || error.code !== "InvalidRequestException") throw error;
            await call("RestoreSecret", { SecretId: secret });
            await change();
          }
        return { secret };
      },
    };
  },
});

import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { type Kubernetes, KubernetesError, paths } from "./kubernetes";

x509.cryptoProvider.set(crypto);
const day = 86_400_000;
const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const pem = (kind: string, bytes: ArrayBuffer) =>
  `-----BEGIN ${kind}-----\n${Buffer.from(bytes)
    .toString("base64")
    .replace(/.{1,64}/g, "$&\n")}-----END ${kind}-----\n`;

/** A certificate for one name that only stands for itself. */
export async function selfSigned(host: string, days = 365) {
  const keys = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex"),
    name: `CN=${host}`,
    notBefore: new Date(Date.now() - 3_600_000),
    notAfter: new Date(Date.now() + days * day),
    signingAlgorithm: algorithm,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyCertSign, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: "dns", value: host }]),
    ],
  });
  return {
    cert: certificate.toString("pem"),
    key: pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", keys.privateKey)),
  };
}
const endsAt = (cert: string) => new x509.X509Certificate(cert).notAfter.getTime();

/**
 * The certificate with which the cluster reaches this program. It is made
 * here and told to the cluster, so nobody has to install anything for it.
 */
export async function ownCertificate(cluster: Kubernetes, at: { namespace: string; service: string; hook: string }) {
  const name = `${at.service}-certificate`;
  const decoded = (text = "") => Buffer.from(text, "base64").toString();
  let held = await cluster.get(paths.secret(at.namespace, name));
  if (!held?.data?.["tls.crt"] || endsAt(decoded(held.data["tls.crt"])) < Date.now() + 60 * day) {
    const { cert, key } = await selfSigned(`${at.service}.${at.namespace}.svc`);
    const encoded = (text: string) => Buffer.from(text).toString("base64");
    const next = {
      apiVersion: "v1",
      kind: "Secret",
      type: "kubernetes.io/tls",
      metadata: { name, namespace: at.namespace, ...(held && { resourceVersion: held.metadata.resourceVersion }) },
      data: { "tls.crt": encoded(cert), "tls.key": encoded(key) },
    };
    try {
      held = held
        ? await cluster.replace(paths.secret(at.namespace, name), next)
        : await cluster.create(paths.secret(at.namespace), next);
    } catch (error) {
      // Another one of these programs was faster. Its certificate is as good.
      if (!(error instanceof KubernetesError && error.status === 409)) throw error;
      held = (await cluster.get(paths.secret(at.namespace, name)))!;
    }
  }
  const { "tls.crt": cert, "tls.key": key } = held!.data!;
  const path = `/apis/admissionregistration.k8s.io/v1/mutatingwebhookconfigurations/${at.hook}`;
  const hook = (await cluster.get<{ webhooks: { clientConfig: { caBundle?: string } }[] } & object>(path))!;
  if (hook.webhooks.some(({ clientConfig }) => clientConfig.caBundle !== cert))
    await cluster.replace(path, {
      ...hook,
      webhooks: hook.webhooks.map((one) => ({ ...one, clientConfig: { ...one.clientConfig, caBundle: cert } })),
    });
  return { cert: decoded(cert), key: decoded(key) };
}

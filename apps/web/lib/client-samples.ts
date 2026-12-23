/** What a program outside has to be told, ready to be copied. The documentation shows the same. */
export type ClientFacts = { address: string; user: string; secret: string; name: string };

const caddy = ({ address, user, secret, name }: ClientFacts) => `# Caddyfile
${name} {
  tls {
    issuer acme {
      dir ${address}
      eab ${user} ${secret}
    }
  }
  reverse_proxy localhost:8080
}
`;
const certbot = ({ address, user, secret, name }: ClientFacts) => `sudo certbot certonly --standalone \\
  --server ${address} \\
  --eab-kid ${user} --eab-hmac-key ${secret} \\
  --agree-tos --register-unsafely-without-email -d ${name}
`;
const kubernetes = ({ address, user, secret, name }: ClientFacts) => `# issuer.yaml
apiVersion: v1
kind: Secret
metadata: { name: hirz-key, namespace: cert-manager }
stringData:
  key: ${secret}
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata: { name: hirz }
spec:
  acme:
    server: ${address}
    externalAccountBinding:
      keyID: ${user}
      keySecretRef: { name: hirz-key, key: key }
    privateKeySecretRef: { name: hirz-account }
    solvers:
      - http01: { ingress: {} }
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata: { name: shop }
spec:
  secretName: shop-tls
  dnsNames: [${name}]
  issuerRef: { kind: ClusterIssuer, name: hirz }
`;
export const acmeSamples = { caddy, certbot, kubernetes };

/** With the program of strongSwan, for devices that have no screen of their own. */
const est = ({
  address,
  user,
  secret,
  name,
}: ClientFacts) => `pki --gen --type ecdsa --size 256 --outform pem > device.key
pki --req --in device.key --dn "CN=${name}" --san ${name} > device.csr
pki --est --url ${new URL(address).origin} --label ${user} --cacert https-root.pem \\
  --userpass '${user}:${secret}' --in device.csr --outform pem > device.crt
`;
const scep = ({ address, secret, name }: ClientFacts) => `pki --scepca --url ${address} --caout root.crt --raout ra.crt
pki --gen --type rsa --size 2048 --outform pem > device.key
pki --scep --url ${address} --password '${secret}' --in device.key \\
  --cacert-enc ra.crt --cacert-sig ra.crt --cacert root-1.crt --cacert root.crt \\
  --dn "CN=${name}" --san ${name} --outform pem > device.crt
`;
const windows = ({
  address,
  user,
  secret,
}: ClientFacts) => `$key = ConvertTo-SecureString '${secret}' -AsPlainText -Force
$who = New-Object PSCredential '${user}', $key
Add-CertificateEnrollmentPolicyServer -Url ${address} \`
  -Context Machine -Credential $who -AutoEnrollmentEnabled
certutil -pulse
`;
export const samplesFor = {
  acme: acmeSamples,
  est: { strongswan: est },
  scep: { strongswan: scep },
  windows: { powershell: windows },
};

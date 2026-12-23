# Programs that fetch certificates themselves

Many programs can get certificates on their own: web servers, clusters, routers, telephones. They speak ACME, EST or SCEP, and this server answers all three.

1. In the project open **Certificates**, then **Authorities and rules**.
2. At **Programs** press **Add a program**. Say how it asks, and by which rule.
3. You get an address, a key id and a key. You see the key once. Below them is the setting for the program, ready to be copied.

The program gets what the [rule](certificates.md#rules) allows, and nothing else. It renews its certificates itself. When you take one back, it hears about it and gets a new one.

## Caddy

```caddyfile
# Caddyfile
shop.internal {
  tls {
    issuer acme {
      dir https://hirz.example.com/acme/…/directory
      eab KEY_ID KEY
    }
  }
  reverse_proxy localhost:8080
}
```

```sh
sudo caddy start
```

## certbot

```sh
sudo certbot certonly --standalone \
  --server https://hirz.example.com/acme/…/directory \
  --eab-kid KEY_ID --eab-hmac-key KEY \
  --agree-tos --register-unsafely-without-email -d shop.internal
```

certbot renews from then on. If you take a certificate back, it gets a new one the next time that it runs.

## Kubernetes

[cert-manager](https://cert-manager.io) gets certificates into the Secrets of a cluster.

```yaml
# issuer.yaml
apiVersion: v1
kind: Secret
metadata: { name: hirz-key, namespace: cert-manager }
stringData:
  key: KEY
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata: { name: hirz }
spec:
  acme:
    server: https://hirz.example.com/acme/…/directory
    externalAccountBinding:
      keyID: KEY_ID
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
  dnsNames: [shop.internal]
  issuerRef: { kind: ClusterIssuer, name: hirz }
```

```sh
kubectl apply -f issuer.yaml
kubectl wait --for=condition=Ready certificate/shop
```

An Ingress with the annotation `cert-manager.io/cluster-issuer: hirz` gets its certificate from here too.

## Routers, printers and telephones

Two older protocols are common in devices. Choose the one that the settings of the device name.

**EST** wants HTTPS, so your server needs a certificate that the device trusts. The user name and the password go into the device, and the last part of the address is often called the label. With [strongSwan](https://docs.strongswan.org) it looks like this:

```sh
pki --gen --type ecdsa --size 256 --outform pem > device.key
pki --req --in device.key --dn "CN=device.shop.internal" --san device.shop.internal > device.csr
pki --est --url https://hirz.example.com --label USER --cacert https-root.pem \
  --userpass 'USER:PASSWORD' --in device.csr --outform pem > device.crt
```

`https-root.pem` is the root that your server's own HTTPS certificate comes from.

**SCEP** needs only a password, often called the challenge. It works without HTTPS, because every message is encrypted and signed by itself.

```sh
pki --scepca --url https://hirz.example.com/scep/USER --caout root.crt --raout ra.crt
pki --gen --type rsa --size 2048 --outform pem > device.key
pki --scep --url https://hirz.example.com/scep/USER --password 'PASSWORD' --in device.key \
  --cacert-enc ra.crt --cacert-sig ra.crt --cacert root-1.crt --cacert root.crt \
  --dn "CN=device.shop.internal" --san device.shop.internal --outform pem > device.crt
```

A device that only knows DES, 3DES, MD5 or SHA-1 is refused. These can be broken today. It needs AES and SHA-256.

The next time the device signs with the certificate that it has. It needs no password for that, and gets the same names again.

## Windows computers

Windows can enrol at an address, without a certificate server of Microsoft. Run this once on each computer, as an administrator:

```powershell
$key = ConvertTo-SecureString 'PASSWORD' -AsPlainText -Force
$who = New-Object PSCredential 'USER', $key
Add-CertificateEnrollmentPolicyServer -Url https://hirz.example.com/windows/USER/policy `
  -Context Machine -Credential $who -AutoEnrollmentEnabled
certutil -pulse
```

Windows trusts only an address with HTTPS. The names of the computers have to be in the rule.

> Not yet tried on a Windows computer. We tested it with cepces, a program for Linux that speaks the same protocol.

## Other programs

Every program that knows ACME has three fields for this: the address of the directory, the key id and the key. They are often called EAB, for External Account Binding.

## When the program has to prove its names

Whoever has the key gets certificates for every name in the rule. That is enough when you trust the machine.

Two switches ask for more:

- **It has to prove its names.** This server looks whether the name really leads to the program, the way public authorities do it.
- **Without a key.** Anybody who reaches the address may ask, and has to prove the names. Use it for programs that have no field for a key.

| Way           | What this server looks at                                      |
| ------------- | -------------------------------------------------------------- |
| `http-01`     | A page of the program, at port 80 of the name                  |
| `tls-alpn-01` | A certificate that the program shows, at port 443              |
| `dns-01`      | A TXT record at `_acme-challenge`. Names with a star need this |

For the first two this server has to reach the program. If that is in your own network, set `HIRZ_ALLOW_PRIVATE_TARGETS=true`. If your names stand in a name server of your own, name it in `HIRZ_NAME_SERVERS`.

## When somebody has to say yes first

With a rule that needs a yes, the program waits. Most give up after a minute or two and try again later. By then somebody has said yes, and it gets its certificate. Renewals do not ask again.

# Keys for databases and storage

MongoDB, VMware, NetApp and many others can encrypt their own disk. Then the question is where that key lives. Beside the data it protects nothing. Here it lives on another machine, and the database asks for it when it starts, with a protocol that all of them speak: KMIP.

## Turn it on

It is off until you say at which port it listens. Whoever runs the server does this once.

With compose, make a file `compose.override.yaml` beside `compose.yaml`. Docker reads it by itself:

```yaml
services:
  api:
    environment:
      HIRZ_KMIP_PORT: 5696
      # The names at which databases find this server. Without this line it is the host of HIRZ_URL.
      HIRZ_KMIP_NAMES: kms.internal, 10.0.0.5
    ports:
      - "10.0.0.5:5696:5696"
```

```sh
docker compose up -d --wait
```

Write the address in your own network, as in the example, so the port is not open to the internet. In Kubernetes set `kmip.enabled` in the [Helm chart](deploy/kubernetes.md).

## Connect a database

1. In the project open **Encryption keys**, choose **More options** and **Connect one**. Give it a name.
2. Save the two files: one with its certificate and key, and one with the authority that it trusts. The key is shown only then.
3. Give both to the database with the address.

For MongoDB Enterprise:

```sh
mongod --enableEncryption \
  --kmipServerName kms.internal --kmipPort 5696 \
  --kmipServerCAFile hirz-kmip-authority.pem \
  --kmipClientCertificateFile orders.pem
```

It makes its key here on the first start and fetches it on every other one. MongoDB encrypts an empty data folder only. For one with data, let a new member of the replica set copy it.

| Tried with                                | How                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| MongoDB Enterprise 8.3                    | Starts, restarts, takes a new key, and stops when somebody turned its key off |
| PyKMIP 0.11, with KMIP 1.0 to 1.4 and 2.0 | Every operation in the table below that it knows                              |
| VMware, NetApp, Dell, Synology and others | Not tried. They speak the same protocol with the operations below             |

Without the certificate nobody gets as far as the first message. A client sees the keys that it made, and no others.

## What you see here

The keys stand beside your other [encryption keys](keys.md).

- **Turn off** locks the database out the next time it asks. A database that runs goes on, because it has the key in its memory. MongoDB asks again every 15 minutes and stops when the key is off.
- A key that the database destroys is gone for it at once. Here it can be restored for 30 days, because all of its data goes with it.
- The database makes its new keys itself. `mongod --kmipRotateMasterKey` does that.
- The audit log says when each key was made, fetched or ended, by whom and from which address.

> **Keep in mind** that a database does not start when it cannot reach this server. Run [more than one copy](deploy/kubernetes.md) of it, and keep a [backup](self-hosting.md) with the root key somewhere else.

## When a certificate ends

It is good for three years. The dashboard says thirty days before that it ends. Make a **New certificate** from the menu of the client, and change the files in peace: the old one goes on until its end. If it may be in the wrong hands, end it at once in the same place.

You can also bring a request (CSR), so the private key never leaves the machine of the database:

```sh
openssl req -new -newkey rsa:3072 -nodes -keyout orders.key -out orders.csr -subj /CN=orders
hirz call kmip.create --name orders --request "$(cat orders.csr)"
```

## What it speaks

|            |                                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versions   | 1.0, 1.1, 1.2, 1.3, 1.4, 2.0 and 2.1, over TLS 1.2 and 1.3                                                                                                                                     |
| Keys       | AES with 128 and 256 bits, HMAC with SHA-256, SHA-384 and SHA-512                                                                                                                              |
| Operations | Create, Register, ReKey, Get, Locate, Activate, Revoke, Destroy, Encrypt and Decrypt with GCM, MAC, MACVerify, Query, DiscoverVersions, and those that read, add, change and delete attributes |
| Not there  | Key pairs, certificates, secret data, wrapped keys, AES with 192 bits, CBC. A client that asks gets a clear refusal                                                                            |

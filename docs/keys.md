# Encryption keys

Your program sends a text and gets it back encrypted. The key stays on this server, so nobody can steal it from the program, its backup or its database.

1. In the project open **Encryption keys** and make one. Say what it is for and give it a name.
2. Use it from a program, the command line or the API:

```sh
hirz key encrypt cards notes.txt > notes.txt.hirz
hirz key decrypt cards notes.txt.hirz --out notes.txt
```

**Try it** does the same in the dashboard.

## What a key is for

| For                  | What it does                                                   | Chosen for you | Also there                                                                                                    |
| -------------------- | -------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| Encrypting           | Turns a text of up to a megabyte into one that nobody can read | AES-256-GCM    | AES-128-GCM, ChaCha20-Poly1305, RSA-OAEP 2048 to 4096                                                         |
| Signing              | Proves that a file or a message comes from you                 | Ed25519        | ECDSA P-256, P-384, P-521 and secp256k1, RSA-PSS and RSA PKCS #1 with 2048 to 4096 bits, ML-DSA-44, 65 and 87 |
| Shared secret        | A program outside makes a secret that only yours can work out  | ML-KEM-768     | ML-KEM-1024                                                                                                   |
| Authentication codes | Two programs check that a message was not changed              | HMAC-SHA-256   | HMAC-SHA-384, HMAC-SHA-512                                                                                    |

A key does one of these things and never another.

## Encrypting

Say what the text belongs to, such as the number of an order. Decrypting needs the same words, so nobody can put the card of one customer in the row of another.

```sh
hirz key encrypt cards card.txt --context order-1042 > card.txt.hirz
hirz key decrypt cards card.txt.hirz --context order-1042 --reveal
```

RSA encrypts a few hundred bytes only. Its use is that others can encrypt for you with the public key, without asking this server. Put `hirz:1:` in front of the base64 that they send, with the version of the key as the number, and `decrypt` opens it.

### Files that are bigger than a megabyte

Get a data key, encrypt the file with it on your own computer, and forget it. Keep the encrypted data key beside the file. `decrypt` gives it back when you need it.

```sh
hirz call keys.dataKey key=cards
```

## Signing

```sh
hirz key sign releases app.tar.gz > app.tar.gz.sig
hirz key public releases > releases.pem
hirz key verify releases app.tar.gz --signature "$(cat app.tar.gz.sig)"
```

`hirz key verify` ends with 1 when the signature is wrong. Whoever has the public key can check without this server.

- ECDSA and RSA PKCS #1 sign the hash, so the file stays with you and may have any size. The command line does that by itself.
- Ed25519, ML-DSA and RSA-PSS need the message itself, a megabyte at most.
- A signature of ECDSA comes as DER, which OpenSSL reads. For a JWT ask the API for `"format": "raw"`.

To sign programs, jars, commits or packages with the tools that everybody checks with, see [Sign software](signing.md).

## Container images

[cosign](https://docs.sigstore.dev) signs images with a key that stays here. It needs `hirz` on the same computer and nothing else, because the installer also gives it the name that cosign looks for, `sigstore-kms-hirz`.

```sh
cosign generate-key-pair --kms hirz://shop/images
cosign sign --key hirz://shop/images registry.example.com/shop@sha256:9f86d0…
cosign verify --key hirz://shop/images registry.example.com/shop@sha256:9f86d0…
```

`shop` is the project. The first command makes the key if there is none, and writes its public half to `cosign.pub`. Whoever has that file can verify without Hirz: `cosign verify --key cosign.pub …`.

The key is ECDSA P-256. RSA PKCS #1 works as well when you make the key yourself. cosign takes no others from outside. In a build sign in with the [token of the job](ci.md).

## Against quantum computers

Somebody may store what you send today and open it in ten years with a quantum computer. The two algorithms that NIST has standardised against that are here.

- **ML-DSA** (FIPS 204) signs. Choose ML-DSA-65 when you make a key for signing. A signature has 3,309 bytes, where Ed25519 has 64.
- **ML-KEM** (FIPS 203) gives two programs the same secret, and only its encrypted form travels. Call `keys.encapsulate`, or make the secret elsewhere with the public key. `keys.decapsulate` works it out again. Encrypt with the secret.

AES-256, ChaCha20 and HMAC are safe as they are. Bring a key of ML-DSA or ML-KEM along with its seed: that is what OpenSSL 3.5 writes.

## New versions

Choose how often a new version is made, or make one now. New things use the newest version. What older versions encrypted still opens, and what they signed is still right.

To move something to the newest version without seeing it, call `keys.reencrypt`. When nothing uses an old version any more, turn it off under **Versions**. The number of uses there tells you.

AES and ChaCha20 get a new version by themselves after two thousand million uses, long before their safety limit.

## Your own key

In the form for a new key open **More options** and bring a key along: a private key as PEM without a passphrase, or a symmetric key as base64. `openssl` makes both:

```sh
openssl genpkey -algorithm ed25519
openssl rand -base64 32
```

A key made here never leaves, unless you allowed it when you made it. You can take that back, but you cannot allow it later. Taking a key out needs its own right, **Take a key out of here**, and is written in the audit log.

## Databases and storage systems

MongoDB, VMware and others can keep the key of their disk here. They ask for it with [KMIP](kmip.md).

Kubernetes can encrypt its Secrets with a key from here too. Read [Encrypt the secrets of a cluster](cluster-keys.md).

## Who may do what

Roles can allow encrypting without decrypting, or checking without signing, and for one key by its name. A web server that stores cards needs `keys.encrypt` only. An agent asks before it signs.

Every use is in the audit log with the name and the version of the key, never with the text.

## Deleting a key

It stops working at once and is gone after 7 to 30 days. Until then you can restore it. After that **nothing that it encrypted can ever be opened again**, not by us either.

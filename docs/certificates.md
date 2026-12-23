# Certificates

Your servers and programs prove with a certificate who they are. Here you make them yourself, for names that no public authority knows, and they renew themselves.

1. In the project open **Certificates** and press **Make an authority**. Write the end that all your names have, such as `shop.internal`.
2. Press **Trust it** and do what it says, once on every computer that connects to your servers.
3. Press **New certificate** and write the name of the server.

That is all. A certificate is good for 90 days, and a new one is made 30 days before the end.

## On a server

Let the agent bring the certificate and tell the server when there is a new one:

```yaml
# agent.yaml
files:
  - certificate: api.shop.internal
    project: shop
    to: /etc/nginx/tls/api.crt
    key: /etc/nginx/tls/api.key
    run: nginx -s reload
```

```sh
hirz agent agent.yaml
```

- The certificate is made when there is none for this name. You do not have to make it first.
- `certificate` can be a list of names. They all stand in the same certificate.
- Without `key`, the certificate and its key are in one file, as HAProxy wants it.
- `rule` names a rule when the project has several.
- When the certificate is revoked, the server gets a new one.

The page about [files that keep themselves up to date](agent.md) says what else the agent can do. The machine needs three rights: to see certificates, to issue them and to get their keys.

Caddy, certbot, cert-manager and others get their certificates [without the agent](certificate-programs.md).

## By hand

```sh
hirz cert get www.shop.internal shop.internal --out tls
hirz cert list
hirz cert renew www.shop.internal
```

`hirz cert get` writes three files: the certificate with everybody who signed it, its key, and `root.crt`. The root is what a client has to trust.

In the dashboard **Download** gives the same files, or one file with a password for Windows and Java.

## The key stays where it is

When a private key must not leave a machine, make it there and send a request:

```sh
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout till.key -out till.csr -subj "/CN=till.shop.internal" -addext "subjectAltName=DNS:till.shop.internal"
hirz call certificates.create "request=$(cat till.csr)"
```

Such a certificate does not renew itself, because its key is not here. Send a new request before it ends.

## Rules

A rule says what may be issued: for which names, for how long, for what use, with which kinds of keys, and who signs. **Make an authority** also makes the first rule, `default`.

- Give somebody the right to one rule, and they get certificates for nothing else. See [who may do what](access.md).
- With **Somebody has to say yes first**, each new certificate is a request that others read and approve. Renewals go on by themselves.
- The names that an authority may sign for stand in its own certificate. Nobody can change them later, and every program checks them. So a stolen authority for `shop.internal` is worth nothing for `bank.com`.

Every way to a certificate goes through the same rule: the dashboard, the command line, the API and the agent.

## Take one back

```sh
hirz cert revoke api.shop.internal --reason keyCompromise
```

Programs that ask are told at once. They ask in two ways, and both stand in the certificate:

| Way  | What it is                               | How long an answer is good for |
| ---- | ---------------------------------------- | ------------------------------ |
| OCSP | A question about one certificate         | 10 minutes                     |
| CRL  | A list of everything that was taken back | 2 days                         |

Not every program asks. Browsers mostly do not. Short lives protect better than taking back, so let certificates renew themselves and give them few days.

The answers are at `/pki` and come over plain HTTP, because nobody can check a certificate to check a certificate. They are signed, so nobody can change them on the way. If other machines reach this server under another address, set `HIRZ_PKI_URL` before you make the first authority. The address stands in every certificate.

## Before one ends

People hear 30, 14, 7 and 1 days before a certificate ends, and once more when it has ended. The notice goes to its owner and to the administrators of the project, in the bell and by mail. Choose other days under **Authorities and rules**, at **Alerts**.

- What renews itself stays quiet. You hear about it only when the renewal does not work.
- A certificate for a few days is told in its last half, not on its first day.
- A root needs more time, because every computer has to trust the new one first. You hear 365, 180 and 90 days before, and then on the usual days.
- More than five at once come as one notice.

A program of yours can hear it too: the events `certificate.ending` and `authority.ending` go to a program, Slack, Teams or a mailbox that you add under **Events**.

## Authorities

**Make an authority** makes two. The root signs only the other one, and computers trust it for ten years. The second signs your certificates and is replaced by itself, with a new key, before it ends.

With **More options** you also get these:

- **Another authority below the root**, such as one for each department.
- **One that you have already.** Bring its certificate and its key. Everything that it signed stays good.
- **One under another system**, such as the authority of your company. You download a request, they sign it, and you install their certificate.

A root is never replaced by itself, because every computer has to trust the new one first. You [hear about it](#before-one-ends) a year before.

The keys of authorities are encrypted with the key of the project, are never shown and cannot be downloaded.

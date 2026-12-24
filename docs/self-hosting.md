# Run it yourself

Hirz runs on one computer, on a server at any provider, in the big clouds and in Kubernetes. It is the same program everywhere, with every feature.

<!-- try: deploy -->

| Where                                                    | How                                            |
| -------------------------------------------------------- | ---------------------------------------------- |
| A Linux server, at Hetzner, DigitalOcean or anywhere     | [One command](deploy/server.md)                |
| AWS, Google Cloud, Azure                                 | [One server in your account](deploy/clouds.md) |
| Kubernetes, with more than one copy of each part         | [The Helm chart](deploy/kubernetes.md)         |
| Your own machine, or anywhere you like to do it yourself | This page                                      |

## On one machine

One machine with Docker is enough. The compose file starts PostgreSQL, the API, the worker, the dashboard and one door in front of them.

```sh
docker compose up -d --wait
```

## With a domain

Point the domain at the machine, put two lines in a file named `.env` beside `compose.yaml`, and start it with the `https` profile. The certificate is made and renewed by itself.

```sh
# .env
HIRZ_DOMAIN=secrets.example.com
HIRZ_URL=https://secrets.example.com
```

```sh
docker compose --profile https up -d --wait
```

Mail needs `SMTP_URL` and `MAIL_FROM` in the same file. Without them, links for invitations are shown in the dashboard to copy, and a forgotten password cannot be reset.

When you put another proxy in front instead of the `https` profile, it must write the address of the caller into `X-Forwarded-For`. Set `HIRZ_TRUSTED_PROXIES` to the number of proxies between the internet and the API: the door counts as one. A number that is too high lets callers invent their address.

## Reach your own network

People who use the server give it addresses to connect to. So it connects to no private network, unless you say so in `.env`:

```sh
# .env
HIRZ_ALLOW_PRIVATE_TARGETS=true
```

Then everybody who may set up a sync, a rotation or an account can make the server connect to any machine near it. Set it only where you trust all of them. Otherwise put a [gateway](gateways.md) into that network, which goes only where you allow it.

## Who runs the server

The first account made on a new server runs it. Such a person opens "Manage the server" from the menu with their name, and can:

- see every organisation, with how many members, projects and secrets it has
- make an organisation for somebody else, whose owner comes in by invitation
- suspend an organisation, so nobody gets in and its tokens stop, until it is opened again
- close an organisation, which deletes it after 30 days
- block a person, sign them out, or let them run the server too

They cannot read a secret, the name of a secret or the name of a project, and cannot let themselves into an organisation. What they do to an organisation stands in its own audit log. Every change asks for a second factor.

When nobody who runs the server can sign in, use its command line:

```sh
docker compose exec api bun server/administrators.js add you@example.com
docker compose exec api bun server/administrators.js list
docker compose exec api bun server/administrators.js remove old@example.com
```

On a server that everybody can reach, set `HIRZ_SETUP_CODE` to a long random text before the first start. Then only `/sign-up#setup=<the code>` makes the first account.

`HIRZ_SIGN_UP=invited` lets nobody make an account without an invitation. The first account is the exception.

`HIRZ_CONFIRM_EMAIL=true` lets nobody in before they opened a link in their mail. Set it when everybody can sign up. It needs `SMTP_URL`.

## Sell it to others

A server has no plans and no limits. To offer it to customers, as the hosted service does, set a secret key of Stripe and an address for questions:

```sh
# .env
STRIPE_SECRET_KEY=sk_live_…
HIRZ_CONTACT=sales@example.com
HIRZ_CONFIRM_EMAIL=true
```

Now every organisation is on a plan, and its owners find "Plan" in the settings. The plans are in `packages/contracts/src/plans.ts`. They differ in size, in support and in where the server runs. No feature belongs to a plan, and a test holds that.

- A full plan refuses what would be added. What is there stays, and reading a secret never stops.
- Requests are counted and shown. Going over them sends a notice and stops nothing.
- Cards are entered at Stripe. This server keeps the last four digits.
- Each invoice is one payment. When the answer of Stripe is lost, the server looks the payment up and does not ask for it again.
- A renewal that fails is tried again on days 3, 5 and 7. After 14 days the organisation goes to the free plan, and nothing is deleted.
- Whoever runs the server can agree on another price or size with one organisation, under "Organisations".

The server does not work out taxes. Prices are in US dollars. The code was tested against a stand-in and against the mock that Stripe publishes, not yet with a live account.

## The root key

The first start makes a root key. Every secret is sealed under it. Whoever has a backup and the root key can read everything; whoever has only one of them can read nothing. So keep it in another place:

```sh
docker compose run --rm tools root-key
```

To let a key service hold it, set one of these. The credentials come from the usual place of each cloud: the environment, the machine or the cluster.

| Where                                    | `HIRZ_ROOT_KEY_SERVICE`                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| AWS KMS                                  | `aws:arn:aws:kms:eu-west-1:111122223333:key/…`                                  |
| Google Cloud KMS                         | `gcp:projects/…/locations/…/keyRings/…/cryptoKeys/…`                            |
| Azure Key Vault                          | `azure:https://my-vault.vault.azure.net/keys/my-key`                            |
| A hardware module, or a program of yours | `exec:/etc/hirz/pkcs11.sh`, see [deploy/root-key](../deploy/root-key/pkcs11.sh) |

To move from one to another, set the new one, put the old one in `HIRZ_PREVIOUS_ROOT_KEY` (the key itself or the name of its service) and start again. The worker seals every organisation's key under the new one. Then remove the old one. No secret is touched, and none stops working on the way.

When a key service is down, keys that were used in the last hour go on working. A server that starts meanwhile stops with a clear message.

## Back up and put back

```sh
docker compose run --rm tools backup
docker compose stop api worker
docker compose run --rm tools restore hirz-20261222-201500.dump
docker compose up -d --wait
```

Backups are written to `./backups`, or where `HIRZ_BACKUPS` points. `HIRZ_KEEP_BACKUPS=14` keeps the newest fourteen. Let the machine run the first line every night, and copy the files to another machine.

A backup is loaded beside the database that is in use and takes its place only when all of it is there. The database from before stays under another name until you drop it.

On a new machine, give the old root key back first:

```sh
docker compose run --rm -T tools root-key set < root-key.txt
```

## Update

```sh
docker compose run --rm tools backup
git pull
docker compose up -d --build --wait
```

The database is brought to the new version when the API starts. Two servers that start together take turns.

## How much it carries

On 2 vCPU a folder of 100 secrets is read 200 times a second, and 95 of 100 answers come in under 13 milliseconds. This was measured for ten minutes with 120,000 requests and no error, on the ordinary compose file.

- To keep up, the server remembers the last answers in its memory, encrypted under a key that exists only while it runs. A change to a secret, a folder, an import or a right counts from the next request on.
- Do you put PgBouncer in front of PostgreSQL? Use version 1.21 or newer and set `max_prepared_statements` to 200.

## Agents

```sh
docker compose --profile agents up -d --wait
```

This adds the proxy that [agents in containers](agents/containers.md) go through. It has a token for all organisations of this server, which the first start makes. `HIRZ_PROXY_ALLOW` in the `.env` file says where it may go, `HIRZ_PROXY_PORT` where it listens on this machine.

A server without compose takes the same token from `HIRZ_PROXY_SECRET`. Without it, each organisation adds [proxies of its own](agents/proxy.md).

## Watch it

| What                        | Where                                                              |
| --------------------------- | ------------------------------------------------------------------ |
| The process lives           | `/health` on the API                                               |
| It can answer               | `/ready` on the API                                                |
| Numbers for Prometheus      | `/metrics` on the API, with `HIRZ_METRICS_TOKEN` as a bearer token |
| Traces, warnings and errors | sent to `OTEL_EXPORTER_OTLP_ENDPOINT` as JSON over HTTP            |

Logs are JSON lines. Neither logs nor traces hold a value, a token or an address as it was called: every test searches them for the secrets it used.

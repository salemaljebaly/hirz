<div align="center">

<img src="docs/pictures/logo.svg" width="104" alt="">

# Hirz

Secrets for people, machines and agents.<br>
Open source, all of it.

[Start](#start) · [Documentation](docs/README.md) · [Run it on a server](docs/self-hosting.md) · [Move here](docs/migrate/README.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/secrets-dark.png">
  <img alt="The secrets of a shop side by side in development, staging and production. Equal letters are equal values, and what is missing stands out." src="docs/pictures/secrets-light.png">
</picture>

- **Easy first.** Paste an `.env` file, run `hirz run -- npm start`, done. What most people never need stays out of sight until they ask for it.
- **Sealed.** Every value is encrypted with a key of its own project, under a root key that stays with you: a file, AWS KMS, Google Cloud KMS, Azure Key Vault or a hardware module.
- **Made for agents too.** They use a credential and never see it. Big changes wait for your yes, and one switch stops them all.
- **One licence, no locked parts.** Apache-2.0 for every feature.

## Start

You need Docker.

```sh
git clone https://github.com/salemaljebaly/hirz && cd hirz
docker compose up -d --wait
```

Open <http://localhost:3000>, make an account and a project, and paste your `.env` file into **Add secrets**.

Then start your app with them. They reach it as environment variables, and no file is written:

```sh
curl -fsSL http://localhost:3000/install.sh | sh
hirz login --server http://localhost:3000
hirz link shop --environment dev
hirz run -- npm start
```

There are also [libraries for eight languages](docs/libraries.md), and a tool server for agents at `/mcp`.

## What it looks like

<table>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/insights-dark.png">
  <img alt="How often the secrets were read on each of the last 30 days, what got old and what nobody reads." src="docs/pictures/insights-light.png">
</picture>

**See what is used.** What got old, what nobody reads, and who reads most.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/approval-dark.png">
  <img alt="A change to two secrets of production, with the old and the new value, waiting for a yes." src="docs/pictures/approval-light.png">
</picture>

**Two pairs of eyes.** A change to production waits until somebody else has looked at it.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/agent-dark.png">
  <img alt="An agent asks to refund an order. The whole request is shown, with the buttons Refuse and Approve." src="docs/pictures/agent-light.png">
</picture>

**Agents ask first.** You see exactly what will be sent. The agent never sees the key.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/database-dark.png">
  <img alt="A database is asked in the browser. The session is marked as recorded." src="docs/pictures/database-light.png">
</picture>

**No shared passwords.** Open servers and databases without knowing the password, recorded.

</td>
</tr>
</table>

## Everything in it

|                           |                                                                                                                                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Secrets**               | [Versions, folders, references, roll back](docs/secrets.md) · [Access and approvals](docs/access.md) · [Audit log](docs/audit.md) · [Leaks in repositories](docs/scanning.md) · [Decoys](docs/decoys.md)                                                   |
| **Credentials that end**  | [Rotations](docs/rotations.md) · [Dynamic secrets](docs/dynamic-secrets.md) · [Servers, databases and Windows screens](docs/accounts.md)                                                                                                                   |
| **Certificates and keys** | [Certificates that renew themselves](docs/certificates.md) · [Encryption keys](docs/keys.md) · [Signing](docs/signing.md)                                                                                                                                  |
| **Where they are used**   | [Syncs](docs/syncs.md) · [Android and iOS apps](docs/mobile.md) · [Builds](docs/ci.md) · [Kubernetes](docs/kubernetes.md) · [Terraform and Pulumi](docs/terraform.md) · [Files that stay up to date](docs/agent.md) · [Private networks](docs/gateways.md) |
| **Agents**                | [Credentials that agents use and never see](docs/agents.md)                                                                                                                                                                                                |
| **Run it**                | [One server](docs/deploy/server.md) · [AWS, Google Cloud, Azure](docs/deploy/clouds.md) · [Helm](docs/deploy/kubernetes.md)                                                                                                                                |

## Work on it

You need [Bun](https://bun.sh) and a PostgreSQL to test with:

```sh
bun install
docker run -d --name hirz-pg -p 54329:5432 -e POSTGRES_PASSWORD=postgres postgres:19
bun run verify
```

`bun run dev` starts everything on <http://localhost:3000>, `bun run --filter @hirz/site dev` the landing page on <http://localhost:3100>, and `bun test tests` runs the real server, the browser, the command line and the containers. The rules for changes are in [AGENTS.md](AGENTS.md), and the reasons behind them in [docs/decisions](docs/decisions/README.md).

Did you find a problem with security? Do not open an issue. Use the private report form of the repository.

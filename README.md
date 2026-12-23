# Hirz

Secrets for people, machines and agents. Open source, all of it.

- **Easy first.** Paste an `.env` file, run `hirz run -- npm start`, done. What most people never need stays out of sight until they ask for it.
- **Sealed.** Every value is encrypted with a key of its own project, under a root key that stays with you: a file, AWS KMS, Google Cloud KMS, Azure Key Vault or a hardware module.
- **Made for agents too.** Agents use a credential and never see it. They get their own limits and their own trail, big changes wait for your yes, and one switch stops them all.
- **One licence, no locked parts.** Apache-2.0 for every feature.

## Start

```sh
git clone https://github.com/salemaljebaly/hirz && cd hirz
docker compose up -d --wait
```

Open <http://localhost:3000>. The dashboard has the whole documentation at `/docs`, and [here it is as files](docs/README.md). To put Hirz where others can reach it, take [one command for a server](docs/deploy/server.md), [a button for AWS, Google Cloud or Azure](docs/deploy/clouds.md) or [the Helm chart](docs/deploy/kubernetes.md).

## Use it in an app

```sh
curl -fsSL https://hirz.example.com/install.sh | sh
```

```sh
hirz login --server https://hirz.example.com
hirz link shop --environment dev
hirz run -- npm start
```

The secrets reach the app as environment variables. No file is written. There are also [libraries for eight languages](docs/libraries.md) and a tool server for agents at `/mcp`.

## Go on

- [Move here](docs/migrate/README.md) from `.env` files or another tool
- [Syncs, webhooks and notices](docs/syncs.md)
- [Rotations](docs/rotations.md), [dynamic secrets](docs/dynamic-secrets.md), [encryption keys](docs/keys.md) and [decoys](docs/decoys.md)
- [Certificates](docs/certificates.md) that renew themselves, from your own authority or a public one
- [Leaks](docs/scanning.md): secrets that somebody wrote into a repository
- [Accounts](docs/accounts.md): open servers, databases and Windows screens without their passwords, recorded
- [Agents](docs/agents.md) that use a credential and never see it
- [Gateways](docs/gateways.md) into private networks
- [Builds](docs/ci.md): GitHub, GitLab, Bitbucket, Jenkins
- [Kubernetes](docs/kubernetes.md): secrets for your pods
- [Terraform, OpenTofu and Pulumi](docs/terraform.md)
- [Files that keep themselves up to date](docs/agent.md)

## Work on it

You need [Bun](https://bun.sh) and a PostgreSQL to test with:

```sh
bun install
docker run -d --name hirz-pg -p 54329:5432 -e POSTGRES_PASSWORD=postgres postgres:19
bun run verify
```

`bun run dev` starts everything on <http://localhost:3000>. `bun run verify` checks the guards, the contract, the types and the unit tests. `bun test tests` runs the real server, the browser, the command line and the containers.

The rules for changes are in [AGENTS.md](AGENTS.md), and the reasons behind them in [docs/decisions](docs/decisions/README.md).

## Report a problem with security

Do not open an issue. Use the private report form of the repository.

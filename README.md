# Hirz

Secrets for people, machines and agents. Open source, all of it.

- **Easy first.** Paste an `.env` file, run `hirz run -- npm start`, done. What most people never need stays out of sight until they ask for it.
- **Sealed.** Every value is encrypted with a key of its own project, under a root key that stays with you: a file, AWS KMS, Google Cloud KMS, Azure Key Vault or a hardware module.
- **Made for agents too.** Agents use a credential and never see it. They get their own limits and their own trail, big changes wait for your yes, and one switch stops them all.
- **One licence, no locked parts.** Apache-2.0 for every feature.

## Start

```bash
git clone <this repository> hirz && cd hirz
docker compose up -d --wait
```

Open <http://localhost:3000>. To put it on a server with a domain, to back it up and to update it, read [docs/self-hosting.md](docs/self-hosting.md). For many machines there is a [Helm chart](docs/deploy/kubernetes.md).

## Use it in an app

```bash
hirz login --server http://localhost:3000
hirz link my-project --environment dev
hirz run -- npm start
```

The secrets reach the app as environment variables. No file is written. There are also [libraries for eight languages](sdks) and a tool server for agents at `/mcp`.

## Go on

- [Move here](docs/migrate/README.md) from `.env` files or another tool
- [Syncs, webhooks and notices](docs/syncs.md)
- [Rotations](docs/rotations.md), [dynamic secrets](docs/dynamic-secrets.md) and [decoys](docs/decoys.md)
- [Agents](docs/agents.md) that use a credential and never see it
- [Gateways](docs/gateways.md) into private networks
- [Builds](docs/ci.md): GitHub, GitLab, Bitbucket, Jenkins
- [Kubernetes](docs/kubernetes.md): secrets for your pods
- [Terraform, OpenTofu and Pulumi](docs/terraform.md)
- [Files that keep themselves up to date](docs/agent.md)

## Work on it

You need Bun and a PostgreSQL to test with.

```bash
bun install
docker run -d -p 54329:5432 -e POSTGRES_PASSWORD=postgres postgres:19
bun run dev         # everything, on http://localhost:3000
bun run verify      # guards, contract, lint, types and unit tests
bun test tests      # the real server, browser, command line and containers
bun tests/evals/run.ts --agent 'my-agent --print "$TASK"'   # an agent and one hundred tasks
```

The rules for changes are in [AGENTS.md](AGENTS.md), and the reasons behind them in [docs/decisions](docs/decisions/README.md).

## Report a problem with security

Do not open an issue. Use the private report form of the repository.

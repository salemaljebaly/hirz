# Agents that use a credential and never see it

An agent needs your services, not your keys. Hirz starts it behind a proxy. The agent calls the service the usual way, and the proxy puts the credential in on the way out. In answers the value is covered again.

<!-- try: agent -->

## Say what it may use

In a project, open **Agents**. Under **Services** add what agents may reach. Under **Bundles** put together what one kind of agent gets, and who may start it. Those people need no right to read the secrets.

The same from the command line:

```sh
hirz call agentServices.create --project shop --body '{
  "name": "shop-api",
  "kind": "http",
  "settings": {
    "hosts": ["api.example.com"],
    "credential": { "type": "bearer", "value": { "environment": "dev", "secret": "API_KEY" } }
  }
}'
hirz call bundles.create --project shop --body '{ "name": "helper", "services": ["shop-api"] }'
```

A service can allow only some methods and paths, and an MCP server only some of its tools. Everything else is refused before it leaves.

## Start it

Write `hirz with <bundle> --` before the command that you use anyway:

```sh
hirz with helper -- my-agent
```

`my-agent` stands for any program: a coding agent in the terminal, an editor with one inside, a script. All that it starts goes through the proxy too. Close an editor that is already open first, or the new window belongs to the old program.

```sh
hirz with helper --task "Answer ticket 7" --for 1h -- my-agent
```

Whoever approves something for the agent sees the task. When the program ends, so does everything it was given.

## Where to run it

| Place                                | Guide                                      | What holds a hostile agent back           |
| ------------------------------------ | ------------------------------------------ | ----------------------------------------- |
| Your own computer                    | this page                                  | Nothing. See [below](#what-this-protects) |
| A container                          | [Containers](agents/containers.md)         | A network with no other way out           |
| A development container              | [Dev containers](agents/dev-containers.md) | The same network                          |
| Kubernetes                           | [Kubernetes](agents/kubernetes.md)         | A network policy                          |
| A sandbox or a server somewhere else | [Other machines](agents/other-machines.md) | What that place allows                    |

The proxy for containers can also run [away from the server](agents/proxy.md).

## What the program finds

Programs that respect the usual variables need nothing more: `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and their relatives are set. For the rest there is:

| Variable                | What it is                                                                        |
| ----------------------- | --------------------------------------------------------------------------------- |
| `HIRZ_MCP_CONFIG`       | A file with the MCP servers of the bundle, in the form `{ "mcpServers": … }`      |
| `ORDERS_URL`            | The address of a database service named `orders`, without a password              |
| `HIRZ_SSH_CONFIG`       | A file for `ssh -F`. Each SSH service is a host with its name                     |
| `HIRZ_SKILLS`           | A folder with the skills of the bundle. `--skills .agents/skills` chooses another |
| Variables of the bundle | Your own. `{shop-api.direct}` and `{token}` in them are filled in                 |

Most agents take the file of MCP servers as an argument:

```sh
hirz with helper -- sh -c 'my-agent --mcp-config "$HIRZ_MCP_CONFIG"'
```

Some programs insist on a key of their own, or ignore proxies. Give the bundle two variables for them. The token opens nothing but the proxy:

```sh
hirz call bundles.update bundle=helper --project shop --body '{
  "variables": { "SHOP_API_URL": "{shop-api.direct}", "SHOP_API_KEY": "{token}" }
}'
hirz with helper -- sh -c 'curl -fsS -H "Authorization: Bearer $SHOP_API_KEY" "$SHOP_API_URL/v1/orders"'
```

## Let a person decide

A service can ask first: always, or only before something changes. The agent waits, and a person sees exactly what would be sent, also on a phone. The answer counts once. When the agent changes one letter, it has to ask again.

## Watch and stop

```sh
hirz sessions --all
hirz stop --all
```

`hirz sessions <id>` lists every request of one agent, also those that were refused. A stop cuts open connections within two seconds. The dashboard shows the same under **Agents**.

An agent can hand a part of what it has to another one, never more:

```sh
hirz with helper -- hirz inside --child --only shop-api -- my-agent
```

## What this protects

The value is never in the environment, the files, the memory or the logs of the agent. That is enough against mistakes: a key in a commit, in a chat or in a log.

On your own computer the agent runs as you. A hostile one could use your sign-in at Hirz, or read the memory of the proxy beside it. Put an agent that you do not trust into a [container](agents/containers.md): there only the proxy can be reached. We test that with a program that tries to get the value in about fifty ways.

A credential also lets the agent do what its service allows. Give the bundle only the methods and paths it needs, and let a person approve the rest. When a service hands out new credentials on request, leave that path out: the proxy covers only values that it knows.

The reasons are in [the decision about the proxy](decisions/agent-proxy.md).

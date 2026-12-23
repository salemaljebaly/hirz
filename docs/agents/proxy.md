# A proxy of your own

Run the proxy where your agents are, and the server somewhere else. It calls the server, so the server needs no way to it.

In the dashboard, open **Agents**, then **Proxies**, and add one. Its token shows once. From the command line:

```sh
export HIRZ_PROXY_TOKEN=$(hirz call proxies.create --body '{ "name": "Office" }' --reveal --get token)
```

## In a container

Make a network with no way out, and let the proxy stand in it and in an ordinary one:

```sh
docker network create --internal \
  -o com.docker.network.bridge.gateway_mode_ipv4=isolated agents
docker run -d --name hirz-proxy --restart unless-stopped --network agents \
  -e HIRZ_URL=https://hirz.example.com -e HIRZ_PROXY_TOKEN -e HIRZ_PROXY_ALLOW=internet \
  -v hirz-proxy:/data hirz/cli proxy --folder /data
docker network connect bridge hirz-proxy
```

Agents in the network `agents` reach it at `http://hirz-proxy:4180`:

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --for 1h --reveal)
docker run --rm --network agents \
  -e HIRZ_AGENT_PROXY=http://hirz-proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-image sh -c 'eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"; my-agent'
```

## As a program

```bash
hirz proxy --port 4180 --folder /var/lib/hirz-proxy --allow internet
```

An agent on your computer can use it too, instead of one that `hirz with` starts for itself:

```bash
hirz with helper --proxy http://proxy.internal:4180 -- my-agent
```

## Settings

| Variable                                    | What it does                                                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HIRZ_URL`                                  | The address of the server                                                                                                                                  |
| `HIRZ_PROXY_TOKEN`, `HIRZ_PROXY_TOKEN_FILE` | The token of the proxy, or a file with it                                                                                                                  |
| `HIRZ_PROXY_ALLOW`, `--allow`               | Where it may go: `internet`, `*.internal`, `10.0.0.0/8:5432`. Without it, anywhere but its own machine and the addresses where clouds hand out credentials |
| `HIRZ_PROXY_FOLDER`, `--folder`             | Where it keeps its certificate. Without it, every start makes a new one that running agents do not trust                                                   |
| `HIRZ_PROXY_ADDRESS`, `--address`           | How agents reach it, for the list in the dashboard                                                                                                         |

The token opens the credentials of every bundle, for sessions that run. Keep it as you would keep those. A new token in the dashboard ends the old one.

## When the server is away

The proxy goes on with what it knows for sixty seconds. After that it refuses everything, because it could no longer hear that a session was stopped.

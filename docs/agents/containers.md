# An agent in a container

The container joins a network where only the proxy can be reached. The internet, your own network and the machine below cannot.

You need the server from [compose.yaml](../self-hosting.md) and a [bundle](../agents.md#say-what-it-may-use). When the server runs somewhere else, start [a proxy of your own](proxy.md) first.

```sh
docker compose --profile agents up -d --wait
```

## Any image

Begin a session. The token is shown once and opens nothing but the proxy:

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --task "Answer ticket 7" --for 1h --reveal)
```

The image needs only a shell and `curl`. The first command fetches what the program has to know, the second is yours:

```sh
docker run --rm --network hirz_agents \
  -e HIRZ_AGENT_PROXY=http://proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-image sh -c 'eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"; my-agent'
```

## An image with Hirz inside

Databases, SSH and skills need the command line in the image:

```dockerfile
# Dockerfile
FROM my-image
RUN curl -fsSL https://hirz.example.com/install.sh | HIRZ_BIN=/usr/local/bin sh
ENTRYPOINT ["hirz", "inside", "--"]
```

```sh
docker build -t my-agent-image .
docker run --rm --network hirz_agents \
  -e HIRZ_AGENT_PROXY=http://proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-agent-image my-agent
```

## In a compose file of your own

```yaml
# compose.agent.yaml
services:
  agent:
    image: my-agent-image
    command: my-agent
    environment:
      HIRZ_AGENT_PROXY: http://proxy:4180
      HIRZ_AGENT_TOKEN:
    networks: [agents]

networks:
  agents: { external: true, name: hirz_agents }
```

```sh
docker compose -f compose.agent.yaml run --rm agent
```

Give the container no other network and no socket of Docker. Either one is a way around the proxy.

## Where the proxy may go

The internet, and no private network. For a database beside the server, write this into the `.env` file of the server:

```sh
# .env
HIRZ_PROXY_ALLOW=internet,db.internal:5432
```

An agent still reaches only what its bundle names.

## End it

A session ends after the time you gave it. This ends it now:

```sh
hirz stop --all
```

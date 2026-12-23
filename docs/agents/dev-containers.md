# An agent in a development container

The container stands in the network of the proxy, so an agent in it, and every terminal, gets out only that way. Start the proxy first, as for [any container](containers.md).

```jsonc
// .devcontainer/devcontainer.json
{
  "image": "my-image",
  "runArgs": ["--network=hirz_agents"],
  "containerEnv": {
    "HIRZ_AGENT_PROXY": "http://proxy:4180",
    "HIRZ_AGENT_TOKEN": "${localEnv:HIRZ_AGENT_TOKEN}"
  },
  "postCreateCommand": "sh .devcontainer/hirz.sh"
}
```

```sh
# .devcontainer/hirz.sh
curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh" > ~/.hirz-agent
for file in ~/.profile ~/.bashrc; do echo '. ~/.hirz-agent' >> "$file"; done
```

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --for 8h --reveal)
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . sh -lc my-agent
```

When the time is over, begin a new session and make the container again with `devcontainer up --workspace-folder . --remove-existing-container`.

The bundle also decides what else the container may load. Name the package registries and the servers of your editor under **More options**, or let it go anywhere without a credential.

This was run with the command line of dev containers. An editor on top of it was not tested.

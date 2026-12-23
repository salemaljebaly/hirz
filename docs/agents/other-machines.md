# An agent in a sandbox or on another machine

Agents talk to the proxy without encryption, so never open its port to the internet. SSH carries it instead: the other machine gets a port of its own that ends at your proxy.

You need a proxy on this machine. The one from [compose.yaml](containers.md) listens on `localhost:4180` already.

```sh
hirz start helper --task "Answer ticket 7" --for 1h --reveal |
  ssh -R 4180:localhost:4180 sandbox '
    read -r HIRZ_AGENT_TOKEN
    export HIRZ_AGENT_TOKEN HIRZ_AGENT_PROXY=http://localhost:4180
    eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"
    my-agent'
```

`sandbox` is the machine as SSH knows it. It needs a shell and `curl`. The token goes through the connection and stands in no command line.

When the connection ends, so does the way out. The session goes on until its time is over, or until you stop it:

```sh
hirz stop --all
```

A sandbox usually has a way to the internet of its own. The agent finds no credential there, but it can send away what it works on. Switch that way off at the sandbox when it matters.

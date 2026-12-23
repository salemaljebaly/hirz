# Files that keep themselves up to date

`hirz agent` writes secrets into files and runs a program when one of them changed. Use it for programs that read a configuration file instead of environment variables.

```yaml
# agent.yaml
every: 60
files:
  - to: /etc/shop/app.env
    project: shop
    environment: prod
    format: env
    mode: "0640"
    owner: "1000:1000"
  - to: /etc/shop/database.conf
    project: shop
    environment: prod
    path: /db
    template: |
      host = {{ HOST }}
      password = {{ PASSWORD | json }}
    run: systemctl reload shop
```

```sh
hirz agent agent.yaml
```

A change arrives in a moment. `every` says after how many seconds everything is compared again, for the case that a message was lost.

- A file is always replaced whole. No program ever reads one that is half written.
- `run` starts once for each change. When it fails it is tried again, also after the agent itself was stopped in between.
- When a secret is missing, the old file stays as it is and the agent says which name it needs.
- `mode` needs its quotes.
- `hirz agent agent.yaml --once` does all of it one time and ends. It fails when a file could not be made.

In a template, `{{ NAME }}` is a value. These can follow it: `json`, `base64`, `url`, `shell`, `trim` and `lines`.

The agent also brings [certificates](certificates.md#on-a-server) and renews them.

On a server, let a [machine identity](ci.md#how-a-machine-signs-in) sign in instead of a person.

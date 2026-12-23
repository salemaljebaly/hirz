# The command line

`hirz` starts your programs with their secrets and does everything that the dashboard does.

## Install it

Your own server hands the installer out:

```sh
curl -fsSL https://hirz.example.com/install.sh | sh
hirz login --server https://hirz.example.com
```

The program goes to `~/.hirz/bin`. `HIRZ_BIN` names another folder and `HIRZ_VERSION` a certain version. There are programs for Linux and macOS, on Intel and ARM.

`hirz login` opens the browser, where you say yes. On a machine without one, `hirz login --no-browser` prints the address. The token is kept in the keychain of the system, or in a file that only you can read when there is none.

## Where it looks

What you type wins over a variable, a variable over the file `.hirz.json` that `hirz link` wrote, and that one over the last sign-in.

A folder can come from anybody, so its file does not decide where a token goes. With `HIRZ_TOKEN`, or when a machine signs in, set `HIRZ_URL` too.

| Variable           | Instead of      |
| ------------------ | --------------- |
| `HIRZ_URL`         | `--server`      |
| `HIRZ_TOKEN`       | `hirz login`    |
| `HIRZ_PROJECT`     | `--project`     |
| `HIRZ_ENVIRONMENT` | `--environment` |
| `HIRZ_PATH`        | `--path`        |

In a build or on a server a [machine](access.md#machines) signs in, and no token is stored.

## In scripts

`--json` answers with JSON, also when something fails. The program ends with 0 when it was done. Every other number means the same in every version:

| Number | What happened                                              |
| ------ | ---------------------------------------------------------- |
| 1      | It was not done                                            |
| 2      | The command was not written right                          |
| 3      | Nobody is signed in                                        |
| 4      | You may not do this                                        |
| 5      | It does not exist                                          |
| 6      | Somebody changed it at the same time, or it exists already |
| 7      | The server cannot be reached, or is busy                   |

`hirz run` ends with the number of the program that it started.

## When the server is down

`hirz run` keeps the last values in an encrypted file and uses them for a day, with a warning. `--offline-hours 0` keeps nothing.

## Every command

These work with all of them:

| Option                    | What it does                             |
| ------------------------- | ---------------------------------------- |
| `--json`                  | Answer with JSON                         |
| `--reveal`                | Show values. Without it they are covered |
| `--server <…>`            | The address of the server                |
| `--project <…>`, `-p`     | The project                              |
| `--environment <…>`, `-e` | The environment                          |
| `--path <…>`              | The folder                               |
| `--help`, `-h`            | Show this help                           |

### hirz login

Sign in through the dashboard.

`hirz login`

| Option          | What it does                     |
| --------------- | -------------------------------- |
| `--no-browser`  | Only print the address           |
| `--token-stdin` | Read a token from standard input |

For example `hirz login --server https://secrets.example.com`.

### hirz logout

Sign out and end the token.

`hirz logout`

### hirz whoami

Show who you are and where.

`hirz whoami`

### hirz projects

List projects.

`hirz projects`

### hirz link

Say which project this folder belongs to.

`hirz link <project>`

For example `hirz link web-shop --environment dev`.

### hirz list

List secrets.

`hirz list`

| Option              | What it does           |
| ------------------- | ---------------------- |
| `--recursive`, `-r` | Folders inside as well |

### hirz get

Read one secret. With --reveal the value is printed.

`hirz get <name>`

| Option          | What it does                                     |
| --------------- | ------------------------------------------------ |
| `--version <…>` | An older version                                 |
| `--out <…>`     | Write it into this file, which only you can read |

For example `hirz get DATABASE_URL --reveal`, `hirz get API_KEY --reveal | pbcopy`, `hirz get ANDROID_KEYSTORE --out upload.jks`.

### hirz set

Write secrets. Without a value it is read from standard input.

`hirz set <name>[=<value>] …`

| Option                | What it does                                                 |
| --------------------- | ------------------------------------------------------------ |
| `--message <…>`, `-m` | Why                                                          |
| `--personal`          | Only for yourself                                            |
| `--comment <…>`       | A note, stored encrypted                                     |
| `--file <…>`          | Keep this file as it is. `hirz run` gives a program its path |

For example `hirz set API_KEY < key.txt`, `hirz set DEBUG=1 LOG_LEVEL=debug -m 'More logs'`, `hirz set GOOGLE_SERVICES --file google-services.json`.

### hirz delete

Delete secrets.

`hirz delete <name> …`

| Option                | What it does        |
| --------------------- | ------------------- |
| `--message <…>`, `-m` | Why                 |
| `--personal`          | Only your own value |

### hirz run

Start a program with the secrets as environment variables.

`hirz run -- <program> [arguments]`

| Option                 | What it does                                                                     |
| ---------------------- | -------------------------------------------------------------------------------- |
| `--watch`, `-w`        | Start it again when a secret changes                                             |
| `--every <…>`          | With --watch: look for changes this often, in seconds (10)                       |
| `--offline-hours <…>`  | When the server is down, use the last values for this long (24). 0 keeps nothing |
| `--need <…>`           | End with an error when one of these is missing or empty: A,B                     |
| `--mask`               | Hide the values in what the program prints. In a CI job this is always so        |
| `--no-mask`            | Do not hide them, also not in a CI job                                           |
| `--keep-own`           | Variables that are set already win over the secrets                              |
| `--allow-loader-names` | Also pass names like PATH and NODE_OPTIONS                                       |

For example `hirz run -- npm start`, `hirz run --watch -e staging -- bun dev`, `hirz run --need DB_URL,API_KEY -- ./deploy.sh`.

### hirz lease

Get a credential of your own for a short time. It ends together with the program.

`hirz lease <dynamic secret> -- <program> [arguments]`

| Option       | What it does                                                                   |
| ------------ | ------------------------------------------------------------------------------ |
| `--for <…>`  | How long: 15m, 2h, 1d. While the program runs it is made longer when it can be |
| `--as <…>`   | The variable for a part of it: url=DATABASE_URL                                |
| `--file <…>` | Write a part to a file that is deleted at the end: privateKey=./id             |
| `--mask`     | Hide the values in what the program prints. In a CI job this is always so      |
| `--no-mask`  | Do not hide them, also not in a CI job                                         |

For example `hirz lease orders --as url=DATABASE_URL -- npm run migrate`, `hirz lease servers --file privateKey=./id --file certificate=./id-cert.pub -- ssh -i ./id deploy@web-1`, `hirz lease orders --for 15m --reveal`.

### hirz connect

Open a server, a database or a cloud without getting its password. The session is recorded.

`hirz connect [<account>] [-- <program> [arguments]]`

| Option         | What it does                                                     |
| -------------- | ---------------------------------------------------------------- |
| `--reason <…>` | Why you need it. Some accounts ask                               |
| `--run <…>`    | Run this one command or statement, print the answer, and end     |
| `--port <…>`   | The port on this machine that leads there. A free one by default |
| `--wait`       | Start no program, and keep the port open until Ctrl+C            |

For example `hirz connect`, `hirz connect shop-db`, `hirz connect web-1 -- scp report.pdf web-1:/tmp/`, `hirz connect shop-db --run "select count(*) from orders"`, `hirz connect aws-prod -- aws s3 ls`, `hirz connect shop-db -- pg_dump {url}`.

### hirz key

Encrypt, decrypt and sign with a key that never leaves the server.

`hirz key <list | encrypt | decrypt | sign | verify | mac | public | kubernetes> [<key>] [<file>]`

| Option            | What it does                                              |
| ----------------- | --------------------------------------------------------- |
| `--context <…>`   | What it belongs to. Opening it needs the same words again |
| `--signature <…>` | For verify: the signature as base64                       |
| `--out <…>`       | For decrypt: the file to write                            |
| `--socket <…>`    | For kubernetes: where it listens                          |

For example `hirz key list`, `hirz key encrypt backups notes.txt > notes.txt.hirz`, `hirz key decrypt backups notes.txt.hirz --out notes.txt`, `hirz key sign releases app.tar.gz > app.tar.gz.sig`, `hirz key verify releases app.tar.gz --signature "$(cat app.tar.gz.sig)"`, `hirz key public releases > releases.pem`, `hirz key kubernetes cluster --socket /run/hirz/keys.sock`.

### hirz cert

Get certificates for servers and programs, renew them and take them back.

`hirz cert <list | get | renew | revoke> [<name>…]`

| Option         | What it does                                                                     |
| -------------- | -------------------------------------------------------------------------------- |
| `--out <…>`    | For get: the folder for the files                                                |
| `--wait <…>`   | For get and renew: the seconds that another authority may take. 300 is the usual |
| `--rule <…>`   | For get: the rule, when the project has several                                  |
| `--reason <…>` | For get: what those read who say yes. For revoke: why, such as keyCompromise     |

For example `hirz cert get api.shop.internal www.shop.internal --out /etc/nginx/tls`, `hirz cert list`, `hirz cert renew api.shop.internal`, `hirz cert revoke api.shop.internal --reason keyCompromise`.

### hirz sign

Sign programs with a key that never leaves the server.

`hirz sign [list|ask|jar|exe|gpg-key|module] …`

| Option             | What it does                                                                  |
| ------------------ | ----------------------------------------------------------------------------- |
| `--reason <…>`     | What you want to sign, for whoever says yes                                   |
| `--signatures <…>` | How many signatures you need. Usually 1                                       |
| `--hours <…>`      | For how long. Usually 8                                                       |
| `--wait`           | Wait until somebody has said yes                                              |
| `--timestamp <…>`  | The time server of your authority, so that signatures outlive the certificate |
| `--owner <…>`      | Whose key it is, as a name and an email address                               |

For example `hirz sign ask releases --reason "Version 2.4" --wait`, `hirz sign jar shop.jar releases`, `hirz sign exe setup.exe releases --timestamp http://timestamp.example.com`, `hirz sign gpg-key releases --owner "Shop releases <releases@example.com>"`.

### hirz scan

Find secrets that were written into files, changes or the history of git. It needs no sign-in.

`hirz scan [<folder>]`

| Option        | What it does                                                           |
| ------------- | ---------------------------------------------------------------------- |
| `--staged`    | Only what the next commit would add                                    |
| `--history`   | Everything that was ever committed, on every branch                    |
| `--since <…>` | Only commits after this one, such as origin/main                       |
| `--install`   | Check every commit of this repository before it is made                |
| `--accept`    | Write what is found to .hirz-allow, so that only new ones are reported |

For example `hirz scan`, `hirz scan --install`, `hirz scan --history --json`, `hirz scan --since origin/main`.

### hirz mobile

Sign Android and iOS apps with files that stay in Hirz.

`hirz mobile [check | add | apple | match | new | define | setup | run] …`

| Option                 | What it does                                                                     |
| ---------------------- | -------------------------------------------------------------------------------- |
| `--alias <…>`          | With add: the key in the keystore, when there is more than one                   |
| `--password-stdin`     | With add and match: read the password of the file from standard input            |
| `--key-id <…>`         | With add: the key id of a .p8, when its file has another name                    |
| `--issuer <…>`         | With add: the issuer id of App Store Connect                                     |
| `--owner <…>`          | With new: the name in the certificate                                            |
| `--kind <…>`           | With apple and match: app-store (without a word), ad-hoc or development          |
| `--app <…>`            | With apple and match: the bundle id of an app. Can be repeated                   |
| `--device <…>`         | With apple: a device that may run the app, NAME=UDID                             |
| `--branch <…>`         | With match: the branch of the repository                                         |
| `--yes`, `-y`          | With apple and match: do it. Without this you only see what would change         |
| `--new-certificate`    | With apple: make one although the team has some that are not here                |
| `--define <…>`         | With run: more values that go into a Flutter app: A,B                            |
| `--message <…>`, `-m`  | Why                                                                              |
| `--watch`, `-w`        | Start it again when a secret changes                                             |
| `--every <…>`          | With --watch: look for changes this often, in seconds (10)                       |
| `--offline-hours <…>`  | When the server is down, use the last values for this long (24). 0 keeps nothing |
| `--need <…>`           | End with an error when one of these is missing or empty: A,B                     |
| `--mask`               | Hide the values in what the program prints. In a CI job this is always so        |
| `--no-mask`            | Do not hide them, also not in a CI job                                           |
| `--keep-own`           | Variables that are set already win over the secrets                              |
| `--allow-loader-names` | Also pass names like PATH and NODE_OPTIONS                                       |

For example `hirz mobile`, `hirz mobile add android/key.properties`, `hirz mobile setup`, `hirz mobile add distribution.p12 Shop.mobileprovision AuthKey_2X9R4HXF34.p8 --issuer <id>`, `hirz mobile apple --app com.example.shop`, `hirz mobile match git@github.com:example/certificates.git`, `hirz mobile define API_URL FLAVOR`, `hirz mobile run -- flutter build appbundle`, `hirz mobile run -- flutter build ipa`, `hirz mobile run -- bundle exec fastlane beta`.

### hirz agent

Keep files with secrets and certificates up to date, and tell programs when they change.

`hirz agent <config.yaml>`

| Option                | What it does                                                      |
| --------------------- | ----------------------------------------------------------------- |
| `--once`              | Write the files, run what follows, and end                        |
| `--offline-hours <…>` | When the server is down at the start, use values of this age (24) |

For example `hirz agent /etc/hirz/agent.yaml`, `HIRZ_SIGN_IN=kubernetes HIRZ_MACHINE=<id> hirz agent agent.yaml --once`.

### hirz with

Start an agent that can use the credentials of a bundle and never sees them.

`hirz with <bundle> -- <program> [arguments]`

| Option         | What it does                                                           |
| -------------- | ---------------------------------------------------------------------- |
| `--name <…>`   | What it is called in the dashboard. The name of the program by default |
| `--task <…>`   | What it is for. Whoever approves something sees it                     |
| `--for <…>`    | How long at most: 30m, 8h. It ends together with the program anyway    |
| `--only <…>`   | Fewer services than the bundle has: shop-api,orders                    |
| `--skills <…>` | Write the shared skills into this folder, such as .agents/skills       |
| `--proxy <…>`  | Use a proxy that runs somewhere else: http://proxy.internal:4180       |
| `--allow <…>`  | Where the proxy may go, besides the internet: localhost:5432           |

For example `hirz with helper -- my-agent`, `hirz with helper --task "Answer ticket 7" --for 1h -- my-agent --print "Go"`, `hirz with helper --allow localhost:5432 -- my-agent`.

### hirz start

Begin a session for an agent that runs somewhere else, such as in a container.

`hirz start <bundle>`

| Option       | What it does                                                           |
| ------------ | ---------------------------------------------------------------------- |
| `--name <…>` | What it is called in the dashboard. The name of the program by default |
| `--task <…>` | What it is for. Whoever approves something sees it                     |
| `--for <…>`  | How long at most: 30m, 8h. It ends together with the program anyway    |
| `--only <…>` | Fewer services than the bundle has: shop-api,orders                    |

For example `HIRZ_AGENT_TOKEN=$(hirz start helper --for 1h --reveal)`, `hirz start helper --json --reveal`.

### hirz inside

Start a program in a session that somebody else began, for containers and sandboxes.

`hirz inside -- <program> [arguments]`

| Option         | What it does                                                           |
| -------------- | ---------------------------------------------------------------------- |
| `--skills <…>` | Write the shared skills into this folder, such as .agents/skills       |
| `--child`      | Give it a session of its own, with no more than this one has           |
| `--name <…>`   | What it is called in the dashboard. The name of the program by default |
| `--task <…>`   | What it is for. Whoever approves something sees it                     |
| `--for <…>`    | How long at most: 30m, 8h. It ends together with the program anyway    |
| `--only <…>`   | Fewer services than the bundle has: shop-api,orders                    |

For example `HIRZ_AGENT_PROXY=http://proxy:4180 HIRZ_AGENT_TOKEN=hzn_… hirz inside -- my-agent`, `hirz inside --child --only shop-api -- helper`.

### hirz sessions

List agents that run, and what they asked for.

`hirz sessions [session]`

| Option      | What it does                                      |
| ----------- | ------------------------------------------------- |
| `--all`     | Also those that are over                          |
| `--bundles` | List the bundles that you may start an agent with |

For example `hirz sessions`, `hirz sessions 0199…`, `hirz sessions --bundles`.

### hirz stop

Stop agents. Open connections are cut within two seconds.

`hirz stop <session…>`

| Option  | What it does                                                         |
| ------- | -------------------------------------------------------------------- |
| `--all` | Every agent that you may stop, or with --project all of that project |

For example `hirz stop 0199…`, `hirz stop --all`.

### hirz import

Write the secrets of a file. Shows the differences first.

`hirz import <file | ->`

| Option                | What it does                                       |
| --------------------- | -------------------------------------------------- |
| `--format <…>`, `-f`  | One of env, json, yaml, csv                        |
| `--yes`, `-y`         | Do it. Without this you only see what would change |
| `--message <…>`, `-m` | Why                                                |

For example `hirz import .env`, `hirz import .env --yes`.

### hirz migrate

Move everything over from .env files or another tool. Shows what would happen first.

`hirz migrate [<folder | file>]`

| Option             | What it does                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `--from <…>`       | One of infisical, hashicorp-vault, doppler, aws-secrets-manager, aws-parameter-store, gcp-secret-manager, azure-key-vault, files |
| `--connection <…>` | The name or id of the connection to read with                                                                                    |
| `--set <…>`        | What to read: project=…, mount=…, path=…                                                                                         |
| `--name <…>`       | The name of the new project. For one that exists use --project                                                                   |
| `--only <…>`       | Only this environment, and what it is called here: production=prod                                                               |
| `--replace`        | Also change secrets that are here with another value                                                                             |
| `--yes`, `-y`      | Do it. Without this you only see what would happen                                                                               |

For example `hirz migrate . --name Shop`, `hirz migrate . --project shop --yes`, `hirz migrate --from hashicorp-vault --connection vault --set mount=secret --set layout=first-folder`.

### hirz export

Print every secret as a file.

`hirz export`

| Option               | What it does                         |
| -------------------- | ------------------------------------ |
| `--format <…>`, `-f` | One of env, json, yaml, csv          |
| `--raw`              | Leave references as they are written |

For example `hirz export --format json --reveal > secrets.json`.

### hirz history

Show who changed what.

`hirz history`

| Option        | What it does                |
| ------------- | --------------------------- |
| `--limit <…>` | How many, 20 when not given |

### hirz rollback

Bring the environment back to how it was after a commit.

`hirz rollback <number>`

| Option        | What it does                                       |
| ------------- | -------------------------------------------------- |
| `--yes`, `-y` | Do it. Without this you only see what would change |

### hirz types

Print TypeScript types for the names.

`hirz types`

For example `hirz types > hirz.d.ts`.

### hirz gateway

Let the server reach what is inside this network. No port is opened.

`hirz gateway`

| Option        | What it does                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `--name <…>`  | What this one is called in the dashboard. The name of the machine by default                         |
| `--allow <…>` | Where it may go: db.internal:5432, *.internal, 10.0.0.0/8:5432. Anywhere but this machine by default |

For example `HIRZ_GATEWAY_TOKEN=hzg_… hirz gateway`, `hirz gateway --allow db.internal:5432 --allow 10.1.0.0/16`.

### hirz relay

Run a relay of your own between a server and its gateways. It cannot read what passes.

`hirz relay`

| Option       | What it does            |
| ------------ | ----------------------- |
| `--port <…>` | Where it listens (4100) |

For example `HIRZ_RELAY_SECRET=… hirz relay --port 4100`.

### hirz proxy

Run a proxy for agents. It puts the credentials in, so agents never have them.

`hirz proxy`

| Option          | What it does                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------- |
| `--port <…>`    | Where it listens (4180)                                                                      |
| `--folder <…>`  | Where it keeps its certificate, so agents trust it after a new start                         |
| `--address <…>` | How agents reach it, for the list in the dashboard                                           |
| `--allow <…>`   | Where it may go: internet, *.internal, 10.0.0.0/8:5432. Anywhere but this machine by default |

For example `HIRZ_PROXY_TOKEN=hzx_… hirz proxy`, `hirz proxy --folder /var/lib/hirz-proxy --allow '*.internal'`.

### hirz call

Use any route of the API by its name. Without a name it lists them.

`hirz call [<route>] [<field>=<value> …]`

| Option       | What it does                                     |
| ------------ | ------------------------------------------------ |
| `--body <…>` | The body as JSON, or - for standard input        |
| `--about`    | Show the fields of the route                     |
| `--get <…>`  | Print only this field of the answer, for scripts |

For example `hirz call`, `hirz call projects.grant --about`, `hirz call projects.create name=Shop`, `hirz call projects.create --body '{"name":"Shop"}'`.

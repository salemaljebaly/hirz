# Find leaked secrets

`hirz scan` finds passwords, tokens and keys that somebody wrote into a file.
It reads files, the changes of the next commit, or the whole history of a git
repository. It works on your machine, needs no account and sends nothing. The
server can also [watch repositories](#watch-repositories) at GitHub, GitLab and
Bitbucket.

## Look at a folder

```sh
hirz scan
```

It lists each secret with its file, its line and what it is. It shows only the
first and last letters. `--reveal` shows all of it. The command ends with 1
when it found something, so a script can stop there. `--json` answers with
JSON.

In a git repository it reads the files that git keeps or would keep. Elsewhere
it leaves out folders such as `node_modules`. It does not read files over 5 MB,
and it says which ones those were.

## Stop a commit

```sh
hirz scan --install
```

From now on git checks each commit of this repository before it is made. A
commit that brings a secret in is refused. The hook runs
`hirz scan --staged`. If the repository has a `pre-commit` hook already, add
that line to it yourself.

It is quick: 500 changed files in a repository of 10,000 take well under a
second.

## Look at everything that was ever committed

```sh
hirz scan --history
```

A secret that was taken out again is still in the history, and anybody with a
copy of the repository can read it. The answer names the commit that brought it
in, its author and its date.

In a pull request, look only at its own commits:

```sh
hirz scan --since origin/main
```

## Watch repositories

1. Open the project and choose **Leaks**, then **Add repositories**.
2. Choose a connection to GitHub, GitLab or Bitbucket, or make one there.
3. Tick the repositories and start.

Each one is read once from its first commit. After that, whatever is pushed is
read within a minute, on every branch. A push that is taken back a moment later
is read too if the service still gives it out.

| Service   | To read                                               | So that it says when something is pushed                                                          |
| --------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| GitHub    | **Contents**: read, **Metadata**: read                | **Webhooks**: read and write                                                                      |
| GitLab    | `read_api` and `read_repository`, at least a reporter | `api`, and the role of a maintainer                                                               |
| Bitbucket | `read:repository:bitbucket`                           | `read:webhook:bitbucket`, `write:webhook:bitbucket`, `delete:webhook:bitbucket`, as administrator |

The last column can be left out, and it needs an address of Hirz that begins
with `https://`. Without it Hirz asks every 30 seconds. With it, Hirz still asks
every 5 minutes, in case a call got lost.

Nothing is written into a repository except that webhook. It goes away when you
stop.

### What to do with a finding

Open it. If a secret of this project has the leaked value, the page says which
one:

- When a rotation changes it, **Change it now** makes a new one, and the leaked
  one stops working. You see it happen.
- When not, make a new one where it is used, and save it on the same page.

The finding closes by itself as soon as no secret of the project has the leaked
value any more. If the secret is not in this project, change it where it is used
and say so. If it may stay, say that. A line in `.hirz-allow` on the main branch
says the same.

### What is kept

Hirz keeps where the secret is, who committed it, and its first and last
characters. It does not keep the secret. To recognise it again it keeps a mark
that is made with a key of the project.

The name of the secret that leaked is shown only to those who may read that
secret. Otherwise somebody could push guesses and see here which one is right.
Two rights belong to it: `scanning.read` to see findings, and `scanning.manage`
to decide on them and to choose repositories.

### Limits

- Files over 5 MB are not read.
- When the history is longer than 1 GB, only the newest commits of each branch
  are read. The repository says so.
- One read keeps 5,000 findings.

This was tested with real git and with stand-ins that behave as the three
services say. Public repositories of GitLab and Bitbucket were read from the
services themselves. GitHub itself and the webhooks of all three were not tested
yet.

## When it finds one

Change the secret where it is used. Taking it out of the file is not enough,
because the history keeps it. Then keep the new one in Hirz, and let programs
[read it from there](agent.md).

## When it is not a secret

Write `hirz:allow` on the same line:

```python
token = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB"  # hirz:allow a made-up one for tests
```

Or put its fingerprint in a file called `.hirz-allow` at the top of the
repository. The fingerprint stands beside each result. It stays the same when
the line moves, and it changes when another secret takes its place. To begin
with a repository that has many old ones, write them all at once:

```sh
hirz scan --accept
```

Look at each line of the file before you commit it.

## What it recognises

- Tokens that say what they are, of about 90 services: `ghp_…`, `sk_live_…`,
  `AKIA…`.
- Private keys, JSON Web Tokens and the values in a Secret of Kubernetes.
- Passwords in addresses, such as `postgres://shop:…@host/db`, and after
  `curl -u`.
- Values with a telling name: `DB_PASSWORD=…`, `"apiKey": "…"`. Here it also
  looks at the value. `changeme`, `${TOKEN}` and `<your token>` are not secrets,
  and neither are the checksums of a lock file.

A plain password in a test or a page of documentation is not reported. A token
is.

## How good it is

We measure it with the texts that two other open-source projects test their
own scanners with, and with files of our own. Recall is the share of planted
secrets that it finds. Precision is the share of its findings that were
planted.

| Set                                      | Planted secrets | Recall | Precision |
| ---------------------------------------- | --------------- | ------ | --------- |
| Samples of gitleaks and Truffle Security | 5,993           | 97.3%  | 99.4%     |
| Our own files                            | 960             | 100.0% | 100.0%    |

We wrote our own files and the rules together, so read the second row as a
check that nothing broke. A test stops every change that lowers one of these
numbers. The sets, what was left out and what it still gets wrong are in
[`packages/scan/bench`](../packages/scan/bench/README.md). `bun run scan:measure`
in the repository repeats the measurement.

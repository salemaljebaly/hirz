# Open servers and databases without their passwords

People sign in to servers, databases and clouds with passwords that too many know. Here they open them from Hirz, and never get the password. What happens in a session is recorded.

## Add an account

1. Open **Accounts** in the project, choose **Add an account** and the kind.
2. Fill in the address, the user name and the password. The password becomes a secret in the same folder.
3. Choose **Try and add**. Hirz signs in once. Nothing is stored when that fails.

A server in a private network is reached through a [gateway](gateways.md). If you run Hirz yourself, in that same network, set `HIRZ_ALLOW_PRIVATE_TARGETS=true` instead.

People who may start sessions at that place in the project see **Connect**. Others who see the names of secrets there see that the account exists, and can ask for access.

## Connect in the browser

**Connect** opens a terminal for SSH, an editor for databases, and the screen for Windows. Clouds and Kubernetes have no page of their own here. For them use the command line.

The session ends when you end it, when you leave the page, when its time is over, or when somebody with the right to manage accounts stops it.

## Connect with your own programs

`hirz connect` lists what you may open:

```sh
hirz connect
```

With the name of an account it starts the usual program for that kind, such as `psql` or `ssh`:

```sh
hirz connect shop-db
```

After `--` you choose the program. `{url}` stands for the address:

```sh
hirz connect shop-db -- pg_dump {url} > shop.sql
hirz connect web-1 -- scp report.pdf web-1:/tmp/
```

One statement or one command, and its answer:

```sh
hirz connect shop-db --run "select count(*) from orders"
hirz connect web-1 --run "uptime" --reason "The site is slow"
```

A program with windows needs a port that stays open. This prints one, and keeps it until Ctrl+C:

```sh
hirz connect shop-db --wait --port 15432
```

**While a session runs, that port is open to every program on your computer.** It listens on 127.0.0.1 only. Do not leave it open on a machine that you share. For clouds and Kubernetes a program also needs a token, which only the program that you start gets.

## Rules

Under **Rules** you say how long a session lasts, whether it needs a reason, how long recordings are kept, and which commands pass. Any number of accounts can use the same rules.

- **Commands** are checked for databases, for `--run`, and for Kubernetes and clouds, where a request counts as a command. In a terminal nobody can check them for certain, because a server reads single keys. There they are only written down. Take away the right on the server when something must never happen.
- **Change the password after each session** works with a password that a [rotation](rotations.md) makes or that comes from a [dynamic secret](dynamic-secrets.md).
- **Show the password** lets a person see it during a session. It is written down who saw it, and the password is changed when the session ends.

A session ends when it cannot be recorded any more. Nothing passes without being recorded.

## Look at what happened

Open **Accounts**, then **Sessions**. A session that runs can be watched as it goes on, and stopped. One that ended is played back: a terminal and a screen as they looked, a database as a list of statements and answers.

Recordings are encrypted with the key of the project. They hold what was typed and shown, so also a password that somebody typed at the server. Only people with the right to see recorded sessions can open those of others.

## Find accounts that nobody looks after

Under **Found accounts** choose a place: Active Directory, a database or a Linux server. Hirz reads every day who can sign in there and who is an administrator, and says which of them are looked after here. It changes nothing there.

## Agents

Give an agent an account in its [bundle](agents.md) and switch on **Agents may start sessions** in the rules. The agent then sends statements and gets answers. It sees no password and no recording.

## Windows

- The server has to ask for the password before it shows its screen (network level authentication). That is the usual setting. Hirz connects to no other.
- Hirz signs in with NTLM. It does not speak Kerberos. Members of **Protected Users**, and domains where NTLM is switched off, do not work.
- Files and the clipboard are not passed on.

## What was tested

| Kind                                                                                            | Tested with                                              |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| SSH, PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse, CockroachDB, Kubernetes | A real server                                            |
| AWS                                                                                             | The real `aws` program against an imitation of AWS       |
| Google Cloud, Azure                                                                             | Their real programs against a stand-in, no real account  |
| Snowflake                                                                                       | A stand-in that behaves as its documentation says        |
| Windows, Windows with Active Directory                                                          | xrdp and a Samba domain on Linux, not yet a real Windows |

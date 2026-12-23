# Dynamic secrets

Everybody who needs to get into a database, a cloud or a server gets a credential of their own. It ends by itself, so there is no password to share and none to change when somebody leaves.

1. Connect the service under **Connections**, with an account that may make others.
2. In the project open **Dynamic secrets** and make one: what people may do, how long a credential lasts, and how long at most. One is made and taken away again to see that it works.

Then anybody with the right **Get credentials from a dynamic secret** can have one: in the dashboard with **Get one**, or in a terminal.

```sh
hirz lease orders --as url=DATABASE_URL -- npm run migrate
```

The program gets the credential in its environment. While it runs the credential is made longer, and when it ends the credential ends too. Without `--as` the variables are called `ORDERS_URL`, `ORDERS_USERNAME` and so on. `--file privateKey=./id` writes a part to a file that is deleted at the end.

In a cluster [`HirzLease`](kubernetes.md) does the same for a namespace.

## How it ends

At its time, with **End**, or when the dynamic secret is deleted. The user is deleted over there and its open connections are closed. When the service does not answer, it is tried until it does, and the administrators are told after a while. Whatever happens to the server of Hirz, databases that know an end for a user are told that end as well.

Some credentials cannot be taken back by anybody: a session of an AWS role, a token of Google Cloud, an SSH certificate. They work until their end. Give them a short one.

## Rights

**Only read** and **Read and write** cover what most people need. With **Rights of your own** you write the statements: `{{name}}`, `{{password}}` and `{{until}}` are filled in.

## SSH

Hirz signs a certificate instead of making a user. Put the key that the dashboard shows on every server and name it in `sshd_config`:

```text
TrustedUserCAKeys /etc/ssh/hirz-ca.pub
```

```sh
hirz lease servers --file privateKey=./id --file certificate=./id-cert.pub -- ssh -i ./id deploy@web-1
```

## Good to know

- Cassandra remembers rights for two seconds, so a user that has ended may still ask for that long.
- A credential is shown once. Hirz keeps what it needs to end it, encrypted.
- Vertica, SAP HANA, Azure SQL Database and sessions of AWS roles were not tested on a real server yet. PostgreSQL, MySQL, SQL Server, Oracle, ClickHouse, Cassandra, SAP ASE, MongoDB, Redis, Couchbase, Elasticsearch, Kafka, RabbitMQ, Milvus, LDAP, Kubernetes and SSH were. The clouds and services on the internet were tested against stand-ins that behave as their documentation says.

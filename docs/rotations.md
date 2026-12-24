# Credentials that change on a schedule

A rotation makes a new credential, writes it into the secrets and ends the old one, without a program stopping.

1. Connect the service under **Connections**, with an account that may change others.
2. In the project open **Rotations**, choose the kind and the account, and say how often.

The first one is made at once. From then on each rotation makes a new credential, tries it, writes it into the secrets and ends the old one later. When a step fails, the secrets stay as they were and it is tried again. After three failures, or at once when the service refuses, the administrators of the project are told.

Where changes need an approval, somebody approves the rotation once, and until then nothing happens. After that it writes its secrets without asking again. Nobody can change these secrets by hand while it exists.

## Why nothing stops working

- **Services that make keys** get a new key beside the old one.
- **Databases and accounts with one password** need two accounts with the same rights. They take turns: while programs use the first, the second gets a new password, and the secrets then name the second.
- With one account only, the old password ends at the moment the new one is there. The dashboard says so before you rotate.

The old credential works for another day, unless you choose otherwise. Programs have to read the new one in that time: [Kubernetes](kubernetes.md) starts them again, `hirz run --watch` does too.

Where a service holds two keys at most, such as an IAM user of AWS, there has to be room for the new one. Delete the key that you made by hand once the first rotation has replaced it.

## When one has leaked

**Rotate now** with the box **It has leaked** ends the old one as soon as the new one is there.

```sh
hirz call rotations.rotate rotation=<id> cut=true
```

## What was tested where

PostgreSQL, MySQL, SQL Server, Oracle, ClickHouse, MongoDB, Redis, LDAP, AWS access keys, LiteLLM and Linux accounts were rotated on servers of their own, AWS on an imitation of it. The others were tested against a stand-in that behaves as their documentation says, not yet with a real account.

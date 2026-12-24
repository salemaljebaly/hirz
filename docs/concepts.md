# The parts

An **organisation** holds people, projects and everything they share. You can be in several and change between them.

A **project** is usually one product. It starts with three **environments**: development, staging and production. You can add others.

An environment holds **folders**, and a folder holds **secrets**: a name, a value and, if you like, a comment and tags. One secret belongs to one environment. The dashboard shows the environments side by side, so a missing one stands out.

## Who gets in

| Who           | What it is                                                            | How it signs in                                                            |
| ------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A **person**  | A member of the organisation                                          | Password, passkey, Google, GitHub, or [your own system](single-sign-on.md) |
| A **machine** | A build, a server, a pod                                              | With what its platform gives it, so no token has to be stored              |
| An **agent**  | A program that a person starts. It may never do more than that person | [Through a proxy](agents.md), or with a token of its own                   |

A **role** says what somebody may do, and [access](access.md) says where: in the whole project, in one environment, in one folder.

## How secrets change

Every change is a **commit** with a number, a person and a message, for one secret or for a hundred. You can look at what a commit changed and bring an environment back to how it was after one.

In places where a **policy** says so, a change waits as a **request** until somebody approves it.

## Where secrets go

| Part               | What it does                                                                    |
| ------------------ | ------------------------------------------------------------------------------- |
| **Connection**     | The credential for another service, such as AWS or GitHub                       |
| **Sync**           | [Copies secrets](syncs.md) into that service and keeps them the same            |
| **Rotation**       | [Changes a credential](rotations.md) on a schedule                              |
| **Dynamic secret** | [Makes a credential](dynamic-secrets.md) for one person or program, for a while |
| **Encryption key** | [Encrypts and signs](keys.md) for your programs and never leaves                |
| **Decoy**          | [Warns you](decoys.md) when somebody tries it                                   |
| **Gateway**        | [Reaches a private network](gateways.md) without an open port                   |
| **Webhook**        | [Tells other systems](syncs.md#tell-others-what-happens) what happened          |

## How they are kept

Each value is encrypted under a key made for it alone, from the key of its project. That key is sealed by the key of the organisation, and that one by the root key, which is outside the database. [How a value is encrypted](decisions/encryption.md) has the details.

<!-- try: readers -->

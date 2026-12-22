# Move here

Nothing changes where your secrets are now. You see a report first, and nothing is written before you say so. After writing, every value is read back and compared. When one is different, all of it is undone.

In the dashboard: **Projects**, then **Move here**. On the command line:

```bash
hirz migrate . --name Shop          # what would happen
hirz migrate . --name Shop --yes    # do it
```

| From                     | Command                                                                                             | Needs                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `.env` files             | `hirz migrate <folder>`                                                                             | nothing                                     |
| Infisical                | `hirz migrate --from infisical --connection old --set project=<id>`                                 | a machine identity that may read            |
| HashiCorp Vault, OpenBao | `hirz migrate --from hashicorp-vault --connection old --set mount=secret --set layout=first-folder` | a token that may read and list              |
| Doppler                  | `hirz migrate --from doppler --connection old --set project=shop`                                   | a token that may read the project           |
| AWS Secrets Manager      | `hirz migrate --from aws-secrets-manager --connection aws --set region=eu-central-1`                | `ListSecrets`, `GetSecretValue`             |
| AWS Parameter Store      | `hirz migrate --from aws-parameter-store --connection aws --set path=/shop`                         | `GetParametersByPath`, `DescribeParameters` |
| Google Secret Manager    | `hirz migrate --from gcp-secret-manager --connection google --set project=shop`                     | Secret Manager Viewer and Accessor          |
| Azure Key Vault          | `hirz migrate --from azure-key-vault --connection azure --set vault=shop`                           | Key Vault Secrets User                      |

## What comes along

Environments, folders, names, values, comments, tags, details, reminders, imports and references. A reference is written in our way, and kept only when it reads the same here.

`.env.production`, `production.env` and `.env.production.local` go into the environment `prod`. `.env` goes into the one that `--set environment=dev` names. A folder stays a folder. Examples such as `.env.example` are left out.

Tools without environments put everything into one. With `--set layout=first-folder` the first folder is the environment.

## What does not

The report names everything that has no equal here, so nothing disappears quietly: people, machines, approval policies, syncs, webhooks, rotations, dynamic secrets and older versions. Set these up here before you switch the old tool off.

## Only some of it

```bash
hirz migrate --from doppler --connection old --set project=shop --only prd=prod --yes
hirz migrate . --project shop --replace --yes
```

`--only` takes one environment and says what it is called here. `--project` moves into a project that exists: what is there stays, and `--replace` also changes values that are different. Doing it twice changes nothing.

## Tested with

Infisical and Vault run for real in our tests, and AWS against moto. Doppler, Google and Azure were tested against stand-ins that behave as their documentation says, not yet with a real account.

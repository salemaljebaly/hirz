# Run it at a cloud

Each of these makes one server in your account, with an address, a certificate, a backup every night into a storage of yours, and the root key in the vault of that cloud. When it is done you have a link to make the first account.

The server is the one from [Run it on a server](server.md), so everything there works here too, and nothing of yours goes through us.

These were tested against stand-ins for the clouds, not yet with live accounts.

## AWS

[Make the stack](https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?templateURL=https%3A%2F%2Fhirz-releases.s3.amazonaws.com%2Fhirz.yaml&stackName=hirz), tick the box that allows it to make a role, and wait about five minutes. The link is under "Outputs", at `Open`.

Or with the command line, and [the template](../../deploy/aws/hirz.yaml) from this repository:

```sh
aws cloudformation deploy --stack-name hirz --template-file deploy/aws/hirz.yaml --capabilities CAPABILITY_IAM
aws cloudformation describe-stacks --stack-name hirz --query 'Stacks[0].Outputs'
```

A command line on the server is in the console: EC2, the server, "Connect", "Session Manager". There is no SSH.

Deleting the stack shuts the server down, which sends a last backup, and takes everything away except two things. The outputs name both: the bucket with the backups, and the parameter with the root key, which costs nothing. To go on from them, make a new stack and write the name of the bucket into "Go on with the backups in this bucket".

## Google Cloud

[Open Cloud Shell](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fsalemaljebaly%2Fhirz&cloudshell_workspace=.&show=terminal), choose your project and run:

```sh
sh deploy/google-cloud/hirz.sh up
```

Add `--domain secrets.example.com` for a domain of yours and `--zone` for another place than Belgium. Run again, it makes only what is missing.

```sh
sh deploy/google-cloud/hirz.sh remove
```

This shuts the server down, which sends a last backup, and takes everything away except the bucket with the backups and the secret with the root key. It names both. The next `up` goes on from them.

A command line on the server: `gcloud compute ssh hirz --tunnel-through-iap`.

## Azure

[Make the deployment](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fsalemaljebaly%2Fhirz%2Fmain%2Fdeploy%2Fazure%2Fhirz.json), choose a region, change nothing else and wait about five minutes. The link is under "Outputs", at `open`.

You need the right to give rights in the subscription, as "Owner" has it, because the server gets its own identity for the storage and the vault.

A command line on the server is in the portal: the virtual machine, "Run command".

There are two resource groups. `hirz` holds the server and can be deleted as a whole. Azure may not wait for the server to shut down, so make a last backup before that, with "Run command" and `hirz-server backup`. `hirz-backups` holds the storage and the vault with the root key. Another deployment with the same name goes on from them.

## What it costs

You pay the cloud, not us: one small server, its disk, its address and a few megabytes of storage. The default sizes have 2 GB of memory at AWS and Google Cloud and 4 GB at Azure.

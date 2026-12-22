# Terraform, OpenTofu and Pulumi

One provider makes projects, environments, secrets, machines and access, and reads values without leaving them in the state.

```hcl
terraform {
  required_providers { hirz = { source = "salemaljebaly/hirz" } }
}
provider "hirz" {}

resource "hirz_project" "shop" { name = "Shop" }

variable "password" {
  type      = string
  ephemeral = true
}
resource "hirz_secret" "password" {
  project          = hirz_project.shop.slug
  environment      = "prod"
  name             = "PASSWORD"
  value_wo         = var.password
  value_wo_version = 1
}
```

`HIRZ_URL` and `HIRZ_TOKEN` say where and who. In a build use the [token of the job](ci.md) instead of `HIRZ_TOKEN`.

The provider is not in a registry yet. Build it with `go build` in [terraform](../terraform) and point `dev_overrides` of your `cli.tfrc` at the folder.

## Values and the state file

- `value_wo` is sent and never stored. Raise `value_wo_version` to send a new one. When somebody changes the value by hand, the next plan says so.
- `value` is stored in the state in the clear. Use it for what is not secret.
- `ephemeral "hirz_secret"` and `ephemeral "hirz_secrets"` read values that are used during a run and are in neither the plan nor the state.

| Resource               | What it is                                | Import with                       |
| ---------------------- | ----------------------------------------- | --------------------------------- |
| `hirz_project`         | A project                                 | its slug                          |
| `hirz_environment`     | An environment                            | `project/environment`             |
| `hirz_secret`          | A secret                                  | `project/environment/folder/NAME` |
| `hirz_machine`         | A machine identity                        | its id                            |
| `hirz_machine_sign_in` | How it signs in                           | `machine/kind`                    |
| `hirz_project_access`  | A role for a person, a group or a machine | `project/id`                      |

`data "hirz_project"` reads a project that is kept somewhere else.

## Pulumi

Pulumi uses the same provider:

```bash
pulumi package add terraform-provider ./terraform-provider-hirz
```

```js
const hirz = require("@pulumi/hirz");
const shop = new hirz.Project("shop", { name: "Shop" });
new hirz.Secret("password", {
  project: shop.slug,
  environment: "prod",
  name: "PASSWORD",
  valueWo: password,
  valueWoVersion: 1,
});
```

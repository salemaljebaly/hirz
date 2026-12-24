# Terraform وOpenTofu وPulumi

مزوّد (provider) واحد ينشئ المشاريع والبيئات والأسرار والأجهزة والوصول، ويقرأ القيم دون أن يتركها في الـ state.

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

يحدد `HIRZ_URL` و`HIRZ_TOKEN` أين ومن. وفي عملية بناء استعمل [رمز المهمة](ci.md) بدلًا من `HIRZ_TOKEN`.

ليس المزوّد في أي سجل عام بعد. ابنِه بالأمر `go build` في [terraform](../../terraform)، ووجّه `dev_overrides` في ملف `cli.tfrc` إلى ذلك المجلد.

## القيم وملف الـ state

- `value_wo` تُرسل ولا تُخزَّن أبدًا. ارفع `value_wo_version` لترسل قيمة جديدة. وإذا غيّر أحد القيمة يدويًا ذكرت الخطة التالية ذلك.
- `value` تُخزَّن في الـ state مقروءة. استعملها لما ليس سرًا.
- `ephemeral "hirz_secret"` و`ephemeral "hirz_secrets"` تقرآن قيمًا تُستعمل أثناء التنفيذ ولا تظهر في الخطة ولا في الـ state.

| المورد                 | ما هو                      | يُستورد بـ                         |
| ---------------------- | -------------------------- | --------------------------------- |
| `hirz_project`         | مشروع                      | اسمه القصير (slug)                |
| `hirz_environment`     | بيئة                       | `project/environment`             |
| `hirz_secret`          | سر                         | `project/environment/folder/NAME` |
| `hirz_machine`         | هوية جهاز                  | معرّفه                             |
| `hirz_machine_sign_in` | كيف يدخل الجهاز            | `machine/kind`                    |
| `hirz_project_access`  | دور لشخص أو مجموعة أو جهاز | `project/id`                      |

ويقرأ `data "hirz_project"` مشروعًا يُدار في مكان آخر.

## Pulumi

يستعمل Pulumi المزوّد نفسه:

```sh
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

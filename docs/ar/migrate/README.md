# انقل إلى هنا

لا يتغير شيء في المكان الذي فيه أسرارك الآن. ترى تقريرًا أولًا، ولا يُكتب شيء قبل أن توافق. وبعد الكتابة تُقرأ كل قيمة من جديد وتُقارَن. وإذا اختلفت واحدة تُراجَع عن كل شيء.

في لوحة التحكم: **المشاريع** ثم **انقل إلى هنا**. وفي سطر الأوامر:

```sh
hirz migrate . --name Shop          # what would happen
hirz migrate . --name Shop --yes    # do it
```

| من                       | الأمر                                                                                                | يحتاج إلى                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| ملفات `.env`             | `hirz migrate <folder>`                                                                             | لا شيء                                       |
| Infisical                | `hirz migrate --from infisical --connection old --set project=<id>`                                 | هوية جهاز يجوز لها القراءة                  |
| HashiCorp Vault وOpenBao | `hirz migrate --from hashicorp-vault --connection old --set mount=secret --set layout=first-folder` | رمز يجوز له القراءة وعرض القوائم            |
| Doppler                  | `hirz migrate --from doppler --connection old --set project=shop`                                   | رمز يجوز له قراءة المشروع                   |
| AWS Secrets Manager      | `hirz migrate --from aws-secrets-manager --connection aws --set region=eu-central-1`                | `ListSecrets` و`GetSecretValue`             |
| AWS Parameter Store      | `hirz migrate --from aws-parameter-store --connection aws --set path=/shop`                         | `GetParametersByPath` و`DescribeParameters` |
| Google Secret Manager    | `hirz migrate --from gcp-secret-manager --connection google --set project=shop`                     | دورا Secret Manager Viewer وAccessor        |
| Azure Key Vault          | `hirz migrate --from azure-key-vault --connection azure --set vault=shop`                           | دور Key Vault Secrets User                  |

## ما الذي ينتقل

البيئات والمجلدات والأسماء والقيم والتعليقات والوسوم والتفاصيل والتذكيرات والاستيراد من المجلدات والمراجع. ويُكتب المرجع بطريقتنا، ولا يُحتفظ به إلا إذا أعطى القراءة نفسها هنا.

تذهب `.env.production` و`production.env` و`.env.production.local` إلى البيئة `prod`. ويذهب `.env` إلى البيئة التي يحددها `--set environment=dev`. ويبقى المجلد مجلدًا. وتُترك الأمثلة مثل `.env.example`.

والأدوات التي ليس فيها بيئات تضع كل شيء في بيئة واحدة. ومع `--set layout=first-folder` يكون المجلد الأول هو البيئة.

## ما الذي لا ينتقل

يذكر التقرير كل ما ليس له مقابل هنا، فلا يختفي شيء بصمت: الأشخاص والأجهزة وسياسات الموافقة والمزامنة وخطافات الويب والتدوير والأسرار المؤقتة والنسخ الأقدم. جهّزها هنا قبل أن توقف الأداة القديمة.

## جزء منها فقط

```sh
hirz migrate --from doppler --connection old --set project=shop --only prd=prod --yes
hirz migrate . --project shop --replace --yes
```

يأخذ `--only` بيئة واحدة ويحدد اسمها هنا. وينقل `--project` إلى مشروع موجود: يبقى ما فيه، ويغيّر `--replace` القيم المختلفة أيضًا. وتكرار النقل لا يغيّر شيئًا.

## ما الذي اختُبر

يعمل Infisical وVault فعليًا في اختباراتنا، وتعمل AWS عبر moto. أما Doppler وGoogle وAzure فاختُبرت على بدائل محاكية تتصرف كما تقول وثائقها، ولم تُختبر بعد بحساب حقيقي.

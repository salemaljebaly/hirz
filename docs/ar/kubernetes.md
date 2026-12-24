# Kubernetes

هذه الصفحة عن إيصال الأسرار إلى عنقود. لتشغيل Hirz نفسه هناك اقرأ [شغّله في عنقود](deploy/kubernetes.md). ولتشفير ما يخزّنه العنقود نفسه اقرأ [تشفير أسرار العنقود](cluster-keys.md).

توجد أربع طرق لإيصال الأسرار إلى عنقود. وكلها تدخل بـ service account الخاص بالـ pod أو بالـ namespace، فلا يُخزَّن في العنقود أي رمز من Hirz.

| تريد                                      | استعمل                  |
| ----------------------------------------- | ----------------------- |
| Secret عاديًا يبقى محدّثًا                   | `HirzSecret`            |
| مستخدم قاعدة بيانات خاصًا ينتهي وحده       | `HirzLease`             |
| ملفات في ذاكرة الـ pod، ولا شيء في العنقود | الوسم `hirz.dev/inject` |
| الشيء نفسه عبر Secrets Store CSI driver   | `SecretProviderClass`   |

## التثبيت

```sh
helm install hirz-operator https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-operator-chart.tgz --namespace hirz --create-namespace \
  --set url=https://hirz.example.com
```

ومع `--set 'namespaces={shop,billing}'` لا يحصل المشغّل (operator) على صلاحيات إلا في هذه الـ namespaces.

ثم أنشئ جهازًا في Hirz وطريقة دخوله **Kubernetes**: عنوان العنقود، والـ namespace والـ service account اللذان يجوز لهما الدخول. وأعطه دورًا في المشروع.

## Secret في العنقود

```yaml
apiVersion: hirz.dev/v1
kind: HirzSecret
metadata: { name: shop, namespace: shop }
spec:
  project: shop
  environment: prod
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000, serviceAccount: default }
  secret: { name: shop }
```

يصل التغيير في لحظات. ويُعاد تشغيل الـ Deployments والـ StatefulSets والـ DaemonSets التي تأخذ المفتاح المتغيّر كمتغير بيئة، pod بعد آخر. ومع `restart: never` يعود الأمر إليك، ومع `restart: all` تُحسب أيضًا الـ Secrets المركّبة كملفات.

يصنع `secret.template` مفاتيح من عندك، مثل `url: "postgres://shop:{{ PASSWORD }}@db/shop"`. ومع `secret.type: kubernetes.io/tls` وأمثاله يكون الـ Secret من النوع الذي يتوقعه العنقود.

وعند حذف الكائن يبقى الـ Secret، فلا يفقد برنامج يعمل شيئًا. أما `whenDeleted: delete` فيزيله أيضًا.

ويخبرك `kubectl get hirzsecrets` عن كل واحد: هل هو جاهز، وإن لم يكن فلماذا.

## Secret من العنقود يُرسل إلى Hirz

يسير `HirzPush` في الاتجاه المعاكس، لقيم يصنعها شيء داخل العنقود.

```yaml
apiVersion: hirz.dev/v1
kind: HirzPush
metadata: { name: made-here, namespace: shop }
spec:
  project: shop
  environment: prod
  path: /cluster
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000 }
  secret: { name: made-here }
```

## بيانات دخول خاصة

يحفظ `HirzLease` بيانات دخول من [سر مؤقت](dynamic-secrets.md) داخل Secret.

```yaml
apiVersion: hirz.dev/v1
kind: HirzLease
metadata: { name: orders, namespace: shop }
spec:
  project: shop
  dynamic: orders
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000 }
  secret:
    name: orders
    template: { DATABASE_URL: "{{ url }}" }
```

يُمدَّد عمرها ما أمكن. وقبل أن تنتهي توجد أخرى جديدة، ويُعاد تشغيل ما يستعمل الـ Secret والقديمة ما زالت تعمل. وعند حذف الكائن تنتهي بيانات الدخول ويزول الـ Secret.

وتنتهي بيانات الدخول حتى بلا المشغّل. فإذا أزلته توقفت البرامج التي تستعملها عن الدخول عند موعد انتهائها.

## ملفات في ذاكرة الـ pod

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: shop
  labels: { hirz.dev/inject: "true" }
  annotations:
    hirz.dev/machine: 0198c6a2-0000-7000-8000-000000000000
    hirz.dev/project: shop
    hirz.dev/environment: prod
    hirz.dev/template.database.conf: "password = {{ PASSWORD | json }}"
spec:
  containers:
    - { name: shop, image: shop }
```

تكون الملفات في `/hirz/secrets` قبل أن يبدأ البرنامج، وتتغير عندما يتغير السر. وبلا قالب يوجد ملف واحد هو `secrets.env`.

| Annotation   | المعنى                              | المعتاد         |
| ------------ | ----------------------------------- | --------------- |
| `path`       | مجلد الأسرار                         | `/`             |
| `folder`     | مكان الملفات                        | `/hirz/secrets` |
| `file`       | اسم الملف الذي يضمها كلها           | `secrets.env`   |
| `format`     | `env` أو `json` أو `yaml`           | `env`           |
| `containers` | هذه الحاويات فقط ترى الملفات        | الكل            |
| `mode`       | صلاحيات الملفات                      | `0444`          |
| `once`       | `true`: تُكتب عند البدء ولا تُحدَّث بعده | `false`         |

## Secrets Store CSI driver

ثبّت الـ driver، ثم `--set csi.enabled=true`.

```yaml
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata: { name: shop, namespace: shop }
spec:
  provider: hirz
  parameters:
    machine: 0198c6a2-0000-7000-8000-000000000000
    project: shop
    environment: prod
    objects: |
      - { file: password, secret: PASSWORD }
      - { file: db.conf, template: "{{ HOST }} {{ PASSWORD }}" }
```

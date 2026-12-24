# شغّله في عنقود

يشغّل المخطط كل ما يحتاجه Hirz، ومعه PostgreSQL، بأكثر من نسخة من كل جزء. وإذا توقف أي pod أو الجهاز الذي يحمله، لم يضع شيء تم تأكيده، وتابع الناس عملهم بعد ثوانٍ قليلة.

تحتاج إلى عنقود فيه storage class، وإلى [Helm](https://helm.sh)، وعنوان له شهادة. أما إيصال الأسرار إلى عنقود فاقرأ عنه في [Kubernetes](../kubernetes.md).

## التثبيت

اكتب ما يخصك:

```yaml
# values.yaml
url: https://secrets.example.com
ingress:
  enabled: true
  className: nginx
  annotations: { cert-manager.io/cluster-issuer: letsencrypt }
  tlsSecret: hirz-certificate
```

```sh
helm install hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --create-namespace --values values.yaml
kubectl rollout status statefulset/hirz-database --namespace hirz
kubectl rollout status deployment/hirz-api --namespace hirz
kubectl rollout status deployment/hirz-web --namespace hirz
```

افتح العنوان وأنشئ حسابًا. الحساب الأول هو الذي يدير الخادم.

ينشئ التثبيت الأول المفتاح الجذر في الـ Secret المسمّى `hirz-keys`. من يملك نسخة احتياطية والمفتاح الجذر يقرأ كل شيء، ومن يملك واحدًا منهما فقط لا يقرأ شيئًا. فاحفظه الآن في مكان آخر:

```sh
kubectl get secret hirz-keys --namespace hirz --output go-template='{{index .data "root-key" | base64decode}}' > root-key.txt
```

ولتحفظه خدمة مفاتيح بدلًا من ذلك، ضع `HIRZ_ROOT_KEY_SERVICE` تحت `settings`، كما في [المفتاح الجذر](../self-hosting.md#the-root-key).

## ما الموجود هناك

| الجزء           | النسخ | إذا توقفت واحدة                                                                                       |
| --------------- | ----- | ----------------------------------------------------------------------------------------------------- |
| API             | 2     | تجيب الأخرى                                                                                            |
| العامل (worker) | 2     | تكمل الأخرى. والمهمة التي انقطعت تُنفَّذ من جديد                                                          |
| لوحة التحكم     | 2     | تجيب الأخرى                                                                                            |
| قاعدة البيانات  | 3     | واحدة تكتب، ولا تُؤكَّد الكتابة إلا بعد وصولها إلى ثانية. تتولى الثانية مكانها بعد نحو 10 ثوانٍ في اختبارنا |

تتفق نسخ قاعدة البيانات عبر واجهة Kubernetes باستعمال [Patroni](https://patroni.readthedocs.io). وتكفي للتجربة `database.replicas: 1`.

لاستعمال PostgreSQL خاصة بك، بالإصدار 18 أو أحدث، أنشئ Secret فيه عنوانها. ويجب أن يكون المستخدم المذكور فيه مالك القاعدة ومسموحًا له بإنشاء الأدوار:

```yaml
database:
  external: { secret: my-database, key: url }
```

يفتح `kmip.enabled` خدمة على المنفذ 5696 لأجل [قواعد البيانات التي تحفظ مفاتيحها هنا](../kmip.md). ضع الأسماء التي تجده بها تحت `kmip.names`.

كل القيم مشروحة في [values.yaml](../../../deploy/kubernetes/server/values.yaml). توضع الإعدادات مثل `HIRZ_SIGN_UP` تحت `settings`. أما ما يجب ألا يقرأه أحد هناك، مثل `SMTP_URL`، فضعه في Secret من عندك واذكر اسمه في `settingsSecret`.

## على k3s

[k3s](https://k3s.io) نسخة صغيرة من Kubernetes تُثبَّت بأمر واحد، على خادم واحد أو على خوادم كثيرة. يأتي معها storage class، والمدخل فيها هو Traefik، فاكتب `className: traefik` تحت `ingress`. وإذا كان لديك خادم واحد فإن `database.replicas: 1` توفّر الذاكرة، لأن ثلاث نسخ على جهاز واحد تتوقف معًا.

تشغّل اختباراتنا المخطط على k3s، والمدخل فيها منفذ على الجهاز. ولم يُختبر الدخول عبر Traefik.

## عندما يزيد العمل

يُبقي المخطط عدد النسخ الذي تحدده، ولا يضيف نسخًا من نفسه عندما يزيد الحمل. اكتب عددًا أكبر في `api.replicas` و`web.replicas` و`worker.replicas`، ثم نفّذ أمر [التحديث](#update).

أما الأجهزة التي تزيد وتنقص مع الحمل فمن عمل عنقودك أو سحابتك. لا يشغّل Hirz جهازًا ولا يوقفه. وتجد ما يستطيعه خادم صغير واحد في [كم يتحمّل](../self-hosting.md#how-much-it-carries).

## النسخ الاحتياطي والاستعادة

تُؤخذ نسخة احتياطية كل ليلة عند 2:15 وتبقى أحدث 14 نسخة، في وحدة تخزين خاصة بها. انسخها إلى خارج العنقود أيضًا. ولأخذ نسخة الآن:

```sh
kubectl create job backup-now --from=cronjob/hirz-backup --namespace hirz
kubectl wait --for=condition=complete job/backup-now --namespace hirz --timeout=10m
kubectl logs job/backup-now --namespace hirz
```

لاستعادة نسخة، اذكر اسمها. يتوقف الخادم، وتحل النسخة محل قاعدة البيانات بعد أن تكتمل:

```sh
helm upgrade hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --values values.yaml --set backup.restore=hirz-20261222-021500.dump
kubectl wait --for=condition=complete job --selector app.kubernetes.io/instance=hirz --namespace hirz --timeout=10m
```

ثم شغّل الخادم من جديد بلا تلك القيمة:

```sh
helm upgrade hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --values values.yaml
kubectl rollout status deployment/hirz-api --namespace hirz
```

## التحديث

الأمر نفسه مع مخطط أحدث. يبدأ الإصدار الجديد بجانب القديم ويحدّث قاعدة البيانات والناس يعملون. ويظل الإصدار السابق قادرًا على العمل عليها، فيعيدك إليه `helm rollback hirz --namespace hirz`.

## إزالته

```sh
helm uninstall hirz --namespace hirz --wait
```

تبقى المفاتيح والبيانات والنسخ الاحتياطية، والتثبيت التالي يكمل بها. أما هذا فيحذفها أيضًا، ولا شيء يعيدها:

```sh
kubectl delete namespace hirz
```

# شغّله في سحابة

تنشئ كل طريقة من هذه خادمًا واحدًا في حسابك، له عنوان وشهادة ونسخة احتياطية كل ليلة في تخزين تملكه أنت، والمفتاح الجذر في خزنة تلك السحابة. وعند الانتهاء تحصل على رابط لإنشاء الحساب الأول.

والخادم هو نفسه الموصوف في [شغّله على خادم](server.md)، فكل ما هناك يعمل هنا أيضًا، ولا يمر عبرنا شيء يخصك.

اختُبرت هذه الطرق على بدائل محاكية للسحابات، ولم تُختبر بعد بحسابات حقيقية.

## AWS

[أنشئ الـ stack](https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?templateURL=https%3A%2F%2Fhirz-releases.s3.amazonaws.com%2Fhirz.yaml&stackName=hirz)، وضع علامة على المربع الذي يسمح له بإنشاء دور، وانتظر نحو خمس دقائق. تجد الرابط تحت "Outputs"، عند `Open`.

أو من سطر الأوامر، مع [القالب](../../../deploy/aws/hirz.yaml) الموجود في هذا المستودع:

```sh
aws cloudformation deploy --stack-name hirz --template-file deploy/aws/hirz.yaml --capabilities CAPABILITY_IAM
aws cloudformation describe-stacks --stack-name hirz --query 'Stacks[0].Outputs'
```

تجد سطر أوامر الخادم في لوحة AWS: EC2 ثم الخادم ثم "Connect" ثم "Session Manager". ولا يوجد SSH.

حذف الـ stack يطفئ الخادم، فيرسل نسخة احتياطية أخيرة، ويزيل كل شيء عدا شيئين تذكرهما المخرجات: حاوية النسخ الاحتياطية، والمعامل الذي فيه المفتاح الجذر، وهو لا يكلّف شيئًا. ولتكمل بهما، أنشئ stack جديدًا واكتب اسم الحاوية في "Go on with the backups in this bucket".

## Google Cloud

[افتح Cloud Shell](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fsalemaljebaly%2Fhirz&cloudshell_workspace=.&show=terminal)، واختر مشروعك، ثم نفّذ:

```sh
sh deploy/google-cloud/hirz.sh up
```

أضف `--domain secrets.example.com` إذا كان لديك نطاق، و`--zone` لمكان غير بلجيكا. وإذا نفّذته مرة أخرى فلن ينشئ إلا الناقص.

```sh
sh deploy/google-cloud/hirz.sh remove
```

يطفئ هذا الخادم، فيرسل نسخة احتياطية أخيرة، ويزيل كل شيء عدا حاوية النسخ الاحتياطية والسر الذي فيه المفتاح الجذر، ويذكر اسميهما. والأمر `up` التالي يكمل بهما.

سطر أوامر على الخادم: `gcloud compute ssh hirz --tunnel-through-iap`.

## Azure

[أنشئ الـ deployment](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fsalemaljebaly%2Fhirz%2Fmain%2Fdeploy%2Fazure%2Fhirz.json)، واختر المنطقة، ولا تغيّر شيئًا آخر، وانتظر نحو خمس دقائق. تجد الرابط تحت "Outputs"، عند `open`.

تحتاج إلى صلاحية منح الصلاحيات في الاشتراك، كالتي لدى "Owner"، لأن الخادم يحصل على هوية خاصة به للتخزين والخزنة.

تجد سطر أوامر الخادم في البوابة: الجهاز الافتراضي ثم "Run command".

توجد مجموعتا موارد. في `hirz` الخادم، ويمكن حذفها كلها. وقد لا تنتظر Azure إطفاء الخادم، فخذ نسخة أخيرة قبل ذلك باستعمال "Run command" و`hirz-server backup`. وفي `hirz-backups` التخزين والخزنة التي فيها المفتاح الجذر. وأي deployment آخر بالاسم نفسه يكمل بهما.

## التكلفة

تدفع للسحابة لا لنا: خادم صغير واحد وقرصه وعنوانه وبضعة ميغابايتات من التخزين. الأحجام الافتراضية فيها ذاكرة 2 غيغابايت عند AWS وGoogle Cloud، و4 غيغابايت عند Azure.

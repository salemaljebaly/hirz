# شغّله على خادم

لخادم عليه Ubuntu 24.04 أو أحدث عند Hetzner أو DigitalOcean أو في أي مكان آخر، بذاكرة 2 غيغابايت وعنوان على الإنترنت. ويجب أن يكون المنفذان 80 و443 مفتوحين في الجدار الناري عند مزوّدك.

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh
```

يظهر بعد دقيقة رابط. افتحه وأنشئ الحساب الأول، فهو الذي يدير الخادم. ولا يستطيع أحد أن يسبقك، لأن في الرابط رمزًا.

على توزيعة Linux أخرى فيها systemd، ثبّت أولًا Docker مع إضافة Compose. ثم يتولى الأمر الباقي.

## العنوان

بلا نطاق يكون عنوان الخادم هو اسمه، مثل `https://203.0.113.10`، مع شهادة يقبلها كل متصفح. تمنح Let's Encrypt هذه الشهادات لستة أيام، ويجددها الخادم وحده.

ومع نطاق، وجّهه إلى الخادم ثم اذكره:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh -s -- --domain secrets.example.com
```

ولتغيير العنوان لاحقًا:

```sh
sudo hirz-server set HIRZ_DOMAIN=secrets.example.com HIRZ_URL=https://secrets.example.com HIRZ_CERTIFICATE=domain
```

ترتبط مفاتيح المرور بالعنوان. فعلى من يستعملها أن يدخل بطريقة أخرى مرة واحدة ويضيف مفتاحًا جديدًا.

## العناية به

| لكي                     | نفّذ                                                   |
| ----------------------- | ----------------------------------------------------- |
| ترى ما الذي يعمل        | `sudo hirz-server status`                             |
| تنقله إلى أحدث إصدار    | `sudo hirz-server update`                             |
| تغيّر إعدادًا             | `sudo hirz-server set MAIL_FROM=hirz@example.com`     |
| تضبط ما يجب ألا يراه أحد | `sudo hirz-server set SMTP_URL`، وسيسألك عن القيمة    |
| تقرأ سجلات الأجزاء        | `sudo hirz-server logs api`                           |
| تجعل شخصًا مديرًا للخادم  | `sudo hirz-server administrators add you@example.com` |
| ترى المفتاح الجذر       | `sudo hirz-server root-key`                           |

يبدأ التحديث بنسخة احتياطية. وإذا لم يعمل الإصدار الجديد عاد السابق إلى العمل بكل ما كُتب فيه. الإعدادات في `/opt/hirz/.env`، ويُستعمل أيضًا ملف `compose.override.yaml` إن وضعته بجانبه.

## النسخ الاحتياطية

تُؤخذ نسخة كل ليلة في `/opt/hirz/backups`، وتبقى أحدث 14 نسخة. والنسخة الموجودة على الخادم نفسه تضيع معه، فأرسل نسخة إلى تخزين خارجي:

```sh
sudo hirz-server set 'HIRZ_BACKUPS_TO=s3://my-bucket/hirz?region=eu-west-1' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
sudo hirz-server backup
```

| التخزين                                                             | `HIRZ_BACKUPS_TO`                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Amazon S3                                                           | `s3://bucket/folder?region=eu-west-1`                                                             |
| ما يتوافق مع S3: Hetzner وDigitalOcean Spaces وCloudflare R2 وMinIO | `s3://bucket/folder?region=…&endpoint=https://…`                                                  |
| Google Cloud Storage                                                | `gs://bucket/folder`، مع `GOOGLE_APPLICATION_CREDENTIALS` أو هوية الجهاز                          |
| Azure Blob Storage                                                  | `https://account.blob.core.windows.net/container`، مع `AZURE_CLIENT_ID` وما يتبعه، أو هوية الجهاز |

ومن ذلك الحين تُرسل إليه أيضًا نسخة أخيرة عند إطفاء الخادم.

**احفظ المفتاح الجذر في مكان غير مكان النسخ الاحتياطية.** بدونه لا يستطيع أحد قراءتها، ومعه ومعها يستطيع أي شخص:

```sh
sudo hirz-server root-key
```

ولاستعادة نسخة:

```sh
sudo hirz-server restore newest
sudo hirz-server restore hirz-20261222-021500.dump
```

## الانتقال إلى خادم آخر

على الخادم الجديد، حدد التخزين والمفتاح الجذر الخاصين بالقديم. قيمة `HIRZ_ROOT_KEY` هي ما عرضه `hirz-server root-key` هناك:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh -s -- \
  --backups-to 's3://my-bucket/hirz?region=eu-west-1' --restore \
  --set AWS_ACCESS_KEY_ID=… --set AWS_SECRET_ACCESS_KEY=… --set HIRZ_ROOT_KEY=…
```

وينتهي الأمر بكل ما كان في القديم لحظة إطفائه.

## إزالته

```sh
sudo hirz-server remove
```

تبقى البيانات والنسخ الاحتياطية، والتثبيت من جديد يكمل بها. أما هذا فيحذفها أيضًا، الآن أو لاحقًا، ولا شيء يعيدها. وتبقى النسخ الموجودة في التخزين الخارجي:

```sh
sudo hirz-server remove --with-data
```

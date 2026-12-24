# ملفات تبقى محدّثة وحدها

يكتب `hirz agent` الأسرار في ملفات، ويشغّل برنامجًا إذا تغيّر أحدها. استعمله للبرامج التي تقرأ ملف إعدادات بدلًا من متغيرات البيئة.

```yaml
# agent.yaml
every: 60
files:
  - to: /etc/shop/app.env
    project: shop
    environment: prod
    format: env
    mode: "0640"
    owner: "1000:1000"
  - to: /etc/shop/database.conf
    project: shop
    environment: prod
    path: /db
    template: |
      host = {{ HOST }}
      password = {{ PASSWORD | json }}
    run: systemctl reload shop
```

```sh
hirz agent agent.yaml
```

يصل التغيير في لحظات. ويحدد `every` بعد كم ثانية يُقارَن كل شيء من جديد، تحسبًا لرسالة ضاعت.

- يُستبدل الملف كاملًا دائمًا، فلا يقرأ أي برنامج ملفًا نصف مكتوب.
- يعمل `run` مرة لكل تغيير. وإذا فشل أُعيدت محاولته، حتى لو توقف البرنامج نفسه في الأثناء.
- إذا نقص سر بقي الملف القديم كما هو، وذكر البرنامج الاسم الذي يحتاجه.
- يحتاج `mode` إلى علامتي الاقتباس.
- ينفّذ `hirz agent agent.yaml --once` كل ذلك مرة واحدة ثم ينتهي، ويفشل إذا تعذّر صنع ملف.

في القالب تمثّل `{{ NAME }}` قيمة. ويمكن أن يتبعها: `json` أو `base64` أو `url` أو `shell` أو `trim` أو `lines`.

ويجلب هذا البرنامج [الشهادات](certificates.md#on-a-server) أيضًا ويجددها.

وعلى الخادم، دع [هوية جهاز](ci.md#how-a-machine-signs-in) تدخل بدلًا من شخص.

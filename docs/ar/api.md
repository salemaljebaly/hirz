# الـ API

لا تستعمل لوحة التحكم وسطر الأوامر والمكتبات شيئًا غير هذا الـ API، فكل ما تفعله تستطيع أنت أن تفعله. تبدأ العناوين بـ `/v1`. ويصفه كله `/openapi.json` على خادمك، للبرامج التي تصنع مكتبات اتصال.

## استدعِه

أنشئ رمزًا تحت **حسابك**، أو دع [جهازًا](access.md#machines) يدخل. وأرسله كرمز bearer:

```sh
curl -fsS "$HIRZ_URL/v1/projects" -H "Authorization: Bearer $HIRZ_TOKEN"
curl -fsS "$HIRZ_URL/v1/projects/shop/secrets?environment=dev&reveal=true" -H "Authorization: Bearer $HIRZ_TOKEN"
```

وبدون `reveal=true` تكون القيم مخفية.

يصل سطر الأوامر إلى كل route باسمه. ويُكتب كل حقل على شكل `name=value` أينما كان مكانه في الطلب. وإذا كان في المحتوى أكثر من ذلك فيمكن إعطاؤه بصيغة JSON:

```sh
hirz call projects.list
hirz call secrets.get project=shop name=API_KEY environment=dev
hirz call projects.create name=Billing
hirz call projects.create --body '{ "name": "Orders", "description": "What was bought" }'
```

## الأخطاء

لكل خطأ رمز لا يتغير معناه أبدًا، وجملة يفهمها الناس:

```json
{
  "error": {
    "code": "not_found",
    "message": "There is no secret NOTHING in dev /.",
    "requestId": "0198c6a2-0000-7000-8000-000000000000"
  }
}
```

| الرمز               | الحالة | ماذا تفعل                                                               |
| ------------------- | ------ | ----------------------------------------------------------------------- |
| `invalid_request`   | 400    | انظر في `details`: فيها أسماء الحقول                                    |
| `not_signed_in`     | 401    | انتهى رمز الدخول أو أنه خاطئ                                            |
| `not_allowed`       | 403    | اطلب الصلاحية من شخص يمنحها. تذكرها الرسالة                              |
| `approval_needed`   | 403    | المكان محمي. وفي `details` كيف تطلب                                     |
| `not_found`         | 404    | غير موجود، أو لا يجوز لك أن تعرف بوجوده                                  |
| `conflict`          | 409    | غيّره شخص في الأثناء. اقرأه من جديد                                       |
| `too_many_requests` | 429    | انتظر بقدر ما يقول `Retry-After`                                        |
| `provider_unknown`  | 502    | لم تجب الخدمة الأخرى. ربما نفّذت الأمر وربما لا، فانظر قبل أن تعيد المحاولة |

## أعد المحاولة دون تكرار الفعل

أرسل `Idempotency-Key` مع نص من عندك عندما تنشئ شيئًا أو تغيّره. المفتاح نفسه مع الطلب نفسه يعطي الجواب نفسه ليوم كامل، ولا يُنفَّذ شيء مرتين.

```sh
curl -fsS "$HIRZ_URL/v1/projects" -H "Authorization: Bearer $HIRZ_TOKEN" \
  -H "Idempotency-Key: make-warehouse" -H "Content-Type: application/json" -d '{ "name": "Warehouse" }'
```

## القوائم

تجيب القائمة الطويلة بـ `items` و`next`. مرّر قيمة `next` في `after` لتحصل على الصفحة التالية. وتكون `next` في الصفحة الأخيرة `null`.

## للوكلاء

يقدّم `/mcp` العناوين نفسها كأدوات. يدخل الوكيل عبر المتصفح، ويحصل على الصلاحيات التي تعطيه إياها، ولا تزيد أبدًا على صلاحياتك. والقيم مخفية، وما لا يمكن التراجع عنه يسألك أولًا.

## كل ما هو موجود

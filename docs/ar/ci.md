# الأسرار في عملية البناء

تدخل عملية البناء بالرمز الذي تمنحه منصتها لكل مهمة. لا يُخزَّن شيء في إعدادات المستودع، فلا شيء يمكن سرقته منها.

## كيف يدخل الجهاز

1. افتح **الأجهزة** وأنشئ جهازًا جديدًا.
2. أضف طريقة للدخول. ولعملية بناء هي **OpenID Connect**: عنوان المنصة، وأي مستودع وفرع يجوز لهما الدخول.
3. أعطِ الجهاز دور **مطّلع** في المشروع.

والشيء نفسه من سطر الأوامر:

```sh
hirz call machines.create name="Deploy pipeline"
```

| المنصة    | عنوان المنصة                                  | مثال على الـ subject                              |
| --------- | --------------------------------------------- | ------------------------------------------------- |
| GitHub    | `https://token.actions.githubusercontent.com` | `repo:acme/shop:ref:refs/heads/main`              |
| GitLab    | `https://gitlab.com`                          | `project_path:acme/shop:ref_type:branch:ref:main` |
| Bitbucket | يظهر في إعدادات المستودع                      | يظهر في إعدادات المستودع                          |
| Jenkins   | عنوان Jenkins لديك                            | عنوان المهمة                                      |

## GitHub

```yaml
permissions: { id-token: write, contents: read }
steps:
  - uses: actions/checkout@v6
  - uses: ./ci/github
    with:
      url: https://hirz.example.com
      machine: 0198c6a2-0000-7000-8000-000000000000
      project: shop
      environment: prod
      need: DB_URL,API_KEY
  - run: ./deploy.sh
```

تُخفى كل قيمة في السجل قبل أن تستطيع أي خطوة استعمالها. ومع `as: outputs` أو `as: file` تذهب القيم إلى مخرجات الخطوة أو إلى ملف بدلًا من المتغيرات.

## GitLab وBitbucket وJenkins

- GitLab: ضمّن [ci/gitlab/template.yml](../../ci/gitlab/template.yml) واجعل المهمة ترث من `.hirz`.
- Bitbucket: انسخ الخطوة من [ci/bitbucket/bitbucket-pipelines.yml](../../ci/bitbucket/bitbucket-pipelines.yml).
- Jenkins: ضع [ci/jenkins/vars](../../ci/jenkins/vars) في مكتبة مشتركة واستدعِ `hirzRun`.

تشغّل هذه الثلاث `hirz run`، وهو يفحص ما يطبعه البرنامج ويعرض القيم على شكل `***`. شُغّلت سكربتاتها في اختباراتنا، ولم تُشغَّل بعد على المنصات نفسها.

## أي منصة أخرى

```sh
export HIRZ_URL=https://hirz.example.com HIRZ_SIGN_IN=oidc HIRZ_MACHINE=<id> HIRZ_ID_TOKEN=<token of the job>
curl -fsSL "$HIRZ_URL/install.sh" | sh
hirz run --project shop --environment prod --need DB_URL -- ./deploy.sh
```

# وكيل في بيئة معزولة أو على جهاز آخر

يكلّم الوكلاء الوسيط بلا تشفير، فلا تفتح منفذه على الإنترنت أبدًا. ينقله SSH بدلًا من ذلك: يحصل الجهاز الآخر على منفذ خاص به ينتهي عند وسيطك.

تحتاج إلى وسيط على هذا الجهاز. والوسيط الذي من [compose.yaml](containers.md) يستمع أصلًا على `localhost:4180`.

```sh
hirz start helper --task "Answer ticket 7" --for 1h --reveal |
  ssh -R 4180:localhost:4180 sandbox '
    read -r HIRZ_AGENT_TOKEN
    export HIRZ_AGENT_TOKEN HIRZ_AGENT_PROXY=http://localhost:4180
    eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"
    my-agent'
```

`sandbox` هو الجهاز كما يعرفه SSH. ويحتاج إلى shell و`curl`. ويمر الرمز داخل الاتصال ولا يظهر في أي سطر أوامر.

عندما ينتهي الاتصال ينتهي معه المخرج. وتستمر الجلسة حتى ينتهي وقتها أو توقفها:

```sh
hirz stop --all
```

للبيئة المعزولة في الغالب طريق خاص بها إلى الإنترنت. لا يجد الوكيل هناك بيانات دخول، لكنه يستطيع أن يرسل ما يعمل عليه إلى الخارج. فأغلق ذلك الطريق من البيئة نفسها إذا كان الأمر مهمًا.

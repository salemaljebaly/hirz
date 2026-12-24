# وكيل في حاوية

تنضم الحاوية إلى شبكة لا يمكن الوصول منها إلا إلى الوسيط. فلا تصل إلى الإنترنت ولا إلى شبكتك ولا إلى الجهاز الذي تحتها.

تحتاج إلى الخادم من [compose.yaml](../self-hosting.md) وإلى [حزمة](../agents.md#say-what-it-may-use). وإذا كان الخادم يعمل في مكان آخر فشغّل أولًا [وسيطًا خاصًا بك](proxy.md).

```sh
docker compose --profile agents up -d --wait
```

## أي صورة

ابدأ جلسة. يظهر الرمز مرة واحدة ولا يفتح شيئًا غير الوسيط:

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --task "Answer ticket 7" --for 1h --reveal)
```

لا تحتاج الصورة إلا إلى shell و`curl`. يجلب الأمر الأول ما يجب أن يعرفه البرنامج، والثاني هو أمرك:

```sh
docker run --rm --network hirz_agents \
  -e HIRZ_AGENT_PROXY=http://proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-image sh -c 'eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"; my-agent'
```

## صورة فيها Hirz

تحتاج قواعد البيانات وSSH والمهارات إلى سطر الأوامر داخل الصورة:

```dockerfile
# Dockerfile
FROM my-image
RUN curl -fsSL https://hirz.example.com/install.sh | HIRZ_BIN=/usr/local/bin sh
ENTRYPOINT ["hirz", "inside", "--"]
```

```sh
docker build -t my-agent-image .
docker run --rm --network hirz_agents \
  -e HIRZ_AGENT_PROXY=http://proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-agent-image my-agent
```

## في ملف compose خاص بك

```yaml
# compose.agent.yaml
services:
  agent:
    image: my-agent-image
    command: my-agent
    environment:
      HIRZ_AGENT_PROXY: http://proxy:4180
      HIRZ_AGENT_TOKEN:
    networks: [agents]

networks:
  agents: { external: true, name: hirz_agents }
```

```sh
docker compose -f compose.agent.yaml run --rm agent
```

لا تعطِ الحاوية شبكة أخرى ولا socket الخاص بـ Docker. فكل منهما طريق يلتف حول الوسيط.

## إلى أين يجوز للوسيط أن يذهب

إلى الإنترنت، وليس إلى أي شبكة خاصة. ولقاعدة بيانات بجانب الخادم اكتب هذا في ملف `.env` الخاص بالخادم:

```sh
# .env
HIRZ_PROXY_ALLOW=internet,db.internal:5432
```

ولا يصل الوكيل مع ذلك إلا إلى ما تذكره حزمته.

## إنهاؤها

تنتهي الجلسة بعد الوقت الذي أعطيتها إياه. وهذا ينهيها الآن:

```sh
hirz stop --all
```

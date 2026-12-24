# وكيل في حاوية تطوير

تقف الحاوية في شبكة الوسيط، فلا يخرج الوكيل الذي فيها ولا أي طرفية إلا من هذا الطريق. شغّل الوسيط أولًا، كما مع [أي حاوية](containers.md).

```jsonc
// .devcontainer/devcontainer.json
{
  "image": "my-image",
  "runArgs": ["--network=hirz_agents"],
  "containerEnv": {
    "HIRZ_AGENT_PROXY": "http://proxy:4180",
    "HIRZ_AGENT_TOKEN": "${localEnv:HIRZ_AGENT_TOKEN}"
  },
  "postCreateCommand": "sh .devcontainer/hirz.sh"
}
```

```sh
# .devcontainer/hirz.sh
curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh" > ~/.hirz-agent
for file in ~/.profile ~/.bashrc; do echo '. ~/.hirz-agent' >> "$file"; done
```

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --for 8h --reveal)
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . sh -lc my-agent
```

عندما ينتهي الوقت ابدأ جلسة جديدة، وأنشئ الحاوية من جديد بالأمر `devcontainer up --workspace-folder . --remove-existing-container`.

وتقرر الحزمة أيضًا ما الذي يجوز للحاوية تحميله غير ذلك. اذكر سجلات الحزم وخوادم محررك تحت **خيارات أكثر**، أو دعها تذهب إلى أي مكان بلا بيانات دخول.

شُغّل هذا بسطر أوامر dev containers. ولم يُختبر محرر فوقه.

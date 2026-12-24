# وسيط خاص بك

شغّل الوسيط حيث يوجد وكلاؤك، والخادم في مكان آخر. الوسيط هو الذي يتصل بالخادم، فلا يحتاج الخادم إلى طريق إليه.

في لوحة التحكم افتح **الوكلاء** ثم **الوسطاء** وأضف واحدًا. يظهر رمزه مرة واحدة. ومن سطر الأوامر:

```sh
export HIRZ_PROXY_TOKEN=$(hirz call proxies.create --body '{ "name": "Office" }' --reveal --get token)
```

## في حاوية

أنشئ شبكة بلا مخرج، واجعل الوسيط فيها وفي شبكة عادية معًا:

```sh
docker network create --internal \
  -o com.docker.network.bridge.gateway_mode_ipv4=isolated agents
docker run -d --name hirz-proxy --restart unless-stopped --network agents \
  -e HIRZ_URL=https://hirz.example.com -e HIRZ_PROXY_TOKEN -e HIRZ_PROXY_ALLOW=internet \
  -v hirz-proxy:/data hirz/cli proxy --folder /data
docker network connect bridge hirz-proxy
```

يصل إليه الوكلاء الذين في الشبكة `agents` عند `http://hirz-proxy:4180`:

```sh
export HIRZ_AGENT_TOKEN=$(hirz start helper --for 1h --reveal)
docker run --rm --network agents \
  -e HIRZ_AGENT_PROXY=http://hirz-proxy:4180 -e HIRZ_AGENT_TOKEN \
  my-image sh -c 'eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"; my-agent'
```

## كبرنامج

```sh
hirz proxy --port 4180 --folder /var/lib/hirz-proxy --allow internet
```

ويستطيع وكيل على حاسوبك أن يستعمله أيضًا، بدلًا من الوسيط الذي يشغّله `hirz with` لنفسه:

```sh
hirz with helper --proxy http://proxy.internal:4180 -- my-agent
```

## الإعدادات

| المتغير                                     | ما يفعله                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HIRZ_URL`                                  | عنوان الخادم                                                                                                                                                     |
| `HIRZ_PROXY_TOKEN` و`HIRZ_PROXY_TOKEN_FILE` | رمز الوسيط، أو ملف فيه الرمز                                                                                                                                     |
| `HIRZ_PROXY_ALLOW` و`--allow`               | إلى أين يجوز له أن يذهب: `internet` أو `*.internal` أو `10.0.0.0/8:5432`. وبدونه يذهب إلى أي مكان عدا جهازه نفسه والعناوين التي تمنح فيها السحابات بيانات الدخول |
| `HIRZ_PROXY_FOLDER` و`--folder`             | أين يحفظ شهادته. وبدونه يصنع كل بدء شهادة جديدة لا يثق بها الوكلاء العاملون                                                                                        |
| `HIRZ_PROXY_ADDRESS` و`--address`           | كيف يصل إليه الوكلاء، لأجل القائمة في لوحة التحكم                                                                                                                  |

يفتح الرمز بيانات الدخول في كل الحزم، للجلسات الجارية. فاحفظه كما تحفظها. ورمز جديد في لوحة التحكم ينهي القديم.

## عندما يغيب الخادم

يستمر الوسيط بما يعرفه ستين ثانية. وبعدها يرفض كل شيء، لأنه لم يعد يستطيع أن يعلم بجلسة أُوقفت.

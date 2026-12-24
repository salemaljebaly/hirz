# المكتبات

في الغالب لا تحتاج إلى مكتبة: يسلّم [`hirz run`](README.md#3-start-your-app-with-the-secrets) الأسرار كمتغيرات بيئة، في كل لغات البرمجة. استعمل مكتبة إذا كان على البرنامج أن يلاحظ التغييرات أثناء عمله، أو أن يكتب الأسرار بنفسه.

تقرأ كل المكتبات `HIRZ_URL` و`HIRZ_TOKEN` و`HIRZ_PROJECT` و`HIRZ_ENVIRONMENT` و`HIRZ_PATH`، ما لم تمرّر لها غير ذلك.

<!-- tabs -->

## TypeScript

```ts
import { Hirz } from "@hirz/sdk";

const hirz = new Hirz();
await hirz.get("DATABASE_URL");
await hirz.set({ API_KEY: key }, "New key");
hirz.onChange((names) => console.log("Changed:", names));
```

يكتب `hirz types > hirz.d.ts` أسماء أسرارك كنوع. بعدها لا تُترجَم الشيفرة التي فيها اسم خاطئ.

## Python

```python
from hirz import Hirz

hirz = Hirz()
hirz.get("DATABASE_URL")
hirz.set({"API_KEY": key}, "New key")
hirz.on_change(lambda names: print("Changed:", names))
```

## Go

```go
client, err := hirz.New(hirz.Options{})
url, err := client.Get(ctx, "DATABASE_URL")
err = client.Set(ctx, map[string]string{"API_KEY": key}, "New key")
stop := client.OnChange(func(names []string) { log.Println("Changed:", names) })
```

## Java

```java
try (Hirz hirz = Hirz.fromEnvironment()) {
  hirz.get("DATABASE_URL");
  hirz.set(Map.of("API_KEY", key), "New key");
  hirz.onChange(names -> System.out.println("Changed: " + names));
}
```

## .NET

```csharp
using var hirz = new HirzClient();
await hirz.GetAsync("DATABASE_URL");
await hirz.SetAsync(new Dictionary<string, string> { ["API_KEY"] = key }, "New key");
hirz.OnChange(names => Console.WriteLine($"Changed: {string.Join(", ", names)}"));
```

## Ruby

```ruby
require "hirz"

hirz = Hirz.new
hirz["DATABASE_URL"]
hirz.set({ "API_KEY" => key }, message: "New key")
hirz.on_change { |names| puts "Changed: #{names}" }
```

## PHP

```php
$hirz = new Hirz\Hirz();
$hirz->get('DATABASE_URL');
$hirz->set(['API_KEY' => $key], 'New key');
```

ينسى PHP ذاكرته بعد كل طلب ويب، لذلك تناسب هذه المكتبة العمليات الطويلة والسكربتات. أما خادم الويب فشغّله بالأمر `hirz run -- php-fpm`: تكون القيم عندها متغيرات بيئة ولا ينتظرها أي طلب.

## Rust

```rust
let hirz = hirz::Hirz::from_env()?;
let url = hirz.get("DATABASE_URL")?;
hirz.set([("API_KEY", key)], "New key")?;
let watching = hirz.on_change(|names| println!("Changed: {names:?}"));
```

<!-- end -->

## ما تفعله كلها

- تبقى القيم في الذاكرة وتُقرأ من جديد بعد دقيقة. والبيئة التي لم تتغير لا تُحمَّل من جديد.
- عندما يتوقف الخادم تُستعمل آخر القيم، ليوم واحد على الأكثر.
- عندما يُسحب الوصول تُنسى القيم فورًا.
- لكل خطأ `status` و`code` لا يتغير معناهما أبدًا.

تجتاز كل اللغات اختبارات السلوك نفسها. لم تُنشر الحزم بعد: خذها من [sdks](../../sdks) ومن [packages/sdk](../../packages/sdk).

وللغات الأخرى استعمل [الـ API](api.md) مباشرة.

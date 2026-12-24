# Libraries

Often you need none: [`hirz run`](README.md#3-start-your-app-with-the-secrets) hands the secrets over as environment variables, in every language. Use a library when a program has to notice changes while it runs, or writes secrets itself.

All of them read `HIRZ_URL`, `HIRZ_TOKEN`, `HIRZ_PROJECT`, `HIRZ_ENVIRONMENT` and `HIRZ_PATH`, unless you pass something else.

<!-- tabs -->

## TypeScript

```ts
import { Hirz } from "@hirz/sdk";

const hirz = new Hirz();
await hirz.get("DATABASE_URL");
await hirz.set({ API_KEY: key }, "New key");
hirz.onChange((names) => console.log("Changed:", names));
```

`hirz types > hirz.d.ts` writes the names of your secrets as a type. A wrong name then does not compile.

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

PHP forgets its memory after each web request, so this class suits workers and scripts. Start a web server with `hirz run -- php-fpm`: the values are then environment variables, and no request waits for them.

## Rust

```rust
let hirz = hirz::Hirz::from_env()?;
let url = hirz.get("DATABASE_URL")?;
hirz.set([("API_KEY", key)], "New key")?;
let watching = hirz.on_change(|names| println!("Changed: {names:?}"));
```

<!-- end -->

## What they all do

- Values stay in memory and are read again after a minute. An unchanged environment answers with nothing to download.
- While the server is down the last values are used, for a day at most.
- When access is taken away the values are forgotten at once.
- Errors have a `status` and a `code` that never changes its meaning.

Every language passes the same behaviour tests. The packages are not published yet: take them from [sdks](../sdks) and [packages/sdk](../packages/sdk).

For another language, call [the API](api.md).

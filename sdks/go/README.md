# Hirz for Go

```go
client, err := hirz.New(hirz.Options{})
url, err := client.Get(ctx, "DATABASE_URL")
err = client.Set(ctx, map[string]string{"API_KEY": key}, "New key")
stop := client.OnChange(func(names []string) { log.Println("Changed:", names) })
```

Everything not passed comes from `HIRZ_URL`, `HIRZ_TOKEN`, `HIRZ_PROJECT`, `HIRZ_ENVIRONMENT` and `HIRZ_PATH`.

- Values stay in memory and are read again after a minute. An unchanged environment answers with nothing to download.
- While the server is down the last values are used, for a day at most.
- When access is taken away the values are forgotten at once.
- Errors have a `status` and a `code` that never changes its meaning.

Every language passes the same behaviour tests: `bun run accept sdk-other-languages`.

# Hirz for TypeScript

```ts
import { Hirz } from "@hirz/sdk";

const hirz = new Hirz();
await hirz.get("DATABASE_URL");
await hirz.set({ API_KEY: key }, "New key");
hirz.onChange((names) => console.log("Changed:", names));
```

`hirz types > hirz.d.ts` writes the names of your secrets as a type. A wrong name then does not compile.

Everything not passed comes from `HIRZ_URL`, `HIRZ_TOKEN`, `HIRZ_PROJECT`, `HIRZ_ENVIRONMENT` and `HIRZ_PATH`.

- Values stay in memory and are read again after a minute. An unchanged environment answers with nothing to download.
- While the server is down the last values are used, for a day at most.
- When access is taken away the values are forgotten at once.
- Errors have a `status` and a `code` that never changes its meaning.

Every language passes the same behaviour tests: `bun run accept sdk-other-languages`.

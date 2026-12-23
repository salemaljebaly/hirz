---
name: add-dependency
description: Use when adding, updating or removing a package or an image.
---

# Dependencies

- First look whether Bun, Hono, Next.js or a package already here does it. One
  library for one purpose.
- Add the newest stable release with `bun add`. Versions younger than three days
  are refused by `bunfig.toml`, because that is when bad releases are caught.
- Read what changed between the two versions, and the installed package itself.
- A licence outside the list in `AGENTS.md` is refused by `bun run guard`.
- An image is named with its version and its digest, in `Dockerfile`,
  `compose.yaml` and the tests. Change both together, in every place:
  `git grep -n '@sha256:'`.
- `bun outdated` does not see the Go modules. In `terraform`, `go list -m -u all`
  shows what is newer, also what others bring along. Take those too, because
  security fixes come there first, and run
  `bun test tests/accept/terraform-provider.test.ts`.
- Packages that run a script when they are installed need a reason.

```bash
bun install
bun run verify
```

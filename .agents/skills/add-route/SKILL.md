---
name: add-route
description: Use when adding or changing a route of the API, its query, its body, its answer or an error code.
---

# Add or change a route

A route is one object in `packages/contracts/src`. The server, the dashboard, the
command line, the SDK and the agent tools are all made from it.

1. Write the route in the contract: `summary` (a sentence a person understands),
   `access`, `agent`, and `sensitive` when a value can be in the answer. A read
   that is harmless and frequent is `quiet`.
2. Write the handler in `apps/api/src/modules`. `ctx.tx` is already inside the
   organisation and `ctx.project` was already checked against `access`. Check
   anything narrower (environment, folder, name, tag) with `ctx.project.need`.
3. Return the shape of the contract. What is not in it is cut off.
4. Refuse with `Refusal(code, sentence)`. The codes are in
   `packages/contracts/src/errors.ts`; a new one also needs its sentence under
   `errors` in both files of `apps/web/messages`.
5. Add the words of the event under `events` in both message files.
6. Test it in `tests/accept`: it works, somebody without the right is refused,
   and another organisation gets 404.

Something the caller may not see answers 404 with the same words as something
that does not exist. Validation errors name the field and never repeat its value.

```bash
bun run contract
bun run accept api-contract
```

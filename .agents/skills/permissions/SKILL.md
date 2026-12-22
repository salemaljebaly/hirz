---
name: permissions
description: Use when adding a right, a role or a rule, or when somebody sees or may do too much or too little.
---

# Permissions

- Rights live in `packages/permissions/src/actions.ts`, with the sentence the role
  editor shows. Built-in roles are in `packages/permissions/src/roles.ts`.
- `packages/permissions/src/evaluate.ts` is the only place that decides. A deny
  always wins, and nothing is allowed by default.
- Listing a name and reading its value are two rights.
- Nobody gives more than they have: every route that hands out rights calls
  `mayGive` in `apps/api/src/modules/organizations.ts`.
- A token carries `limits`. They only take away.
- A new right needs its Arabic and English words under `actions` in
  `apps/web/messages`, and a line in the tests of the evaluator.

```bash
bun test packages/permissions
```

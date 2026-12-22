---
name: write-migration
description: Use when adding or changing a table, a column, an index or a constraint.
---

# Write a migration

1. Edit `packages/db/src/schema`. A table of an organisation uses the shared
   columns in `packages/db/src/schema/columns.ts`.
2. In `packages/db`, run `bunx drizzle-kit generate --name <what-it-does>` and read
   every line of the SQL.
3. Row-level security comes from `packages/db/src/security.sql`, which runs after
   every migration and covers every table with an `org_id`. A table without one
   has to be named there, with the reason.

- A new `not null` column on a table with rows needs a default or a backfill first.
- Never rename or drop a column that the version now running still reads: add,
  copy, switch, and drop in a later release.
- A rule that must always hold is a constraint, not a check in the code.
- A released migration is never edited.

```bash
bun run accept tenant-isolation
```

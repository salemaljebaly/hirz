---
name: write-query
description: Use when reading or writing the database, or adding search, sorting or paging.
---

# Write a query

- Requests use `ctx.tx`. It has the role `hirz_app`, and row-level security shows
  it one organisation. `services.system` sees everything: only for signing in,
  jobs and public links, and then the query names its organisation.
- Values are parameters of the `sql` template, never pasted into it.
- Every list has a limit and pages by a cursor on an ordered, unique key.
- Read then write means a lock: `for update` on the row that owns the rule, or one
  statement with the condition in its `where`. Two requests at once is a test.
- Encrypted columns cannot be searched. Search by the fingerprint, which is keyed
  per project (see `apps/api/src/modules/secrets/store.ts`).
- A query on the way of every read is prepared once per connection: `hot` in
  `packages/db/src/client.ts`. One name belongs to one text.
- Something that changes what a read answers has to raise the stamp of its environment
  (triggers in migration 0006), or old answers come from memory. Add the change to
  `tests/accept/performance-budget-freshness.test.ts`.
- Prove it on PostgreSQL. A mocked database proves nothing.

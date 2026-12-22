---
name: write-test
description: Use when deciding which test proves a change, or writing one.
---

# Write a test

| What changed                   | The test that proves it                                   |
| ------------------------------ | --------------------------------------------------------- |
| A rule without a database      | Beside the code, with `fast-check` when it has many cases |
| A route, a query, a job        | `tests/accept`, on a real PostgreSQL                      |
| A screen                       | `tests/browser`, in a real browser                        |
| Two requests at the same time  | Send both with `Promise.all`                              |
| Something that must never leak | Plant a canary value and look for it                      |

- `tests/support/server.ts` starts the whole server on a new database.
- Test what a person or a program sees, not how it is built inside.
- A test that cannot fail proves nothing: break the code once and see it fail.
- Never skip, weaken or delete a test to get green.

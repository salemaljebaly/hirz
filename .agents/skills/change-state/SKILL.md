---
name: change-state
description: Use when something changes state, or a screen or a program still shows the old value.
---

# Change a state

- Write the change with its condition: `update … where status = 'open'`, then look
  at the number of rows. Zero rows means somebody was faster, and that is an answer.
- Work outside the database is a job, sent inside the same transaction with
  `services.jobs.send(tx, …)` (`apps/api/src/core/jobs.ts`). If the transaction
  goes back, the job never existed.
- A job can run twice. Its second run changes nothing.
- A job carries ids, never values.
- What a provider did not answer is `unknown`. Ask it again before repeating.
- Every state has an end: a time limit, or somebody who sees it and can act.
- Keys are cached for five minutes, rights are never cached.

---
name: write-docs
description: Use when behaviour, a setting or a command changed, or a page of the documentation is written.
---

# Write documentation

- Say what to do, then what happens. One idea per sentence, no praise.
- Commands are complete and were run. Never write a version from memory.
- A setting of the server is described where it is read,
  `packages/config/src/index.ts`, and in the documentation page for operators.
- Every page has its twin in `docs/ar`, with the same headings, samples and tables.
  A change goes into both. The few that stay in English are in
  `apps/web/lib/docs/pages.ts`.
- Other products are named only in the guides for moving from them.
- What was not tested against the real service is marked so.

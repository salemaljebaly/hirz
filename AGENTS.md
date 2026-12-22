# Working in this repository

Hirz is an open-source secrets manager: a Bun and TypeScript monorepo with an
API (`apps/api`, Hono), a dashboard (`apps/web`, Next.js), a worker
(`apps/worker`), a CLI (`apps/cli`) and shared packages, on PostgreSQL.
People trust it with their keys. When safety and speed pull apart, choose
safety and say so.

This file holds what is true for every task. How to do one kind of task is in
`.agents/skills/<name>/SKILL.md`. Read the skill before the first edit.

## Rules that are never traded away

1. A secret value never reaches a log, an error, a trace, an audit row, a URL,
   a job payload, an analytics event or an answer to an agent. The test suite
   plants canary values and looks for them everywhere.
2. Every tenant table has a row-level security policy. The tenant comes from
   the session, never from the request.
3. Every route declares its permission. Reading a name and reading its value
   are two permissions.
4. Encryption goes through `packages/crypto` only. No other package imports
   `node:crypto` for encryption. New constructions need a decision record and
   the owner's yes.
5. No feature is switched off by a plan or a licence key. There is no `ee`
   folder and there never will be.
6. A lost answer is "unknown", never "failed". Ask the provider what happened,
   then repair.
7. Every state has a way out, a time limit and somebody who can act on it.
8. A rule that must always hold is a database constraint.

## Where code comes from

- Written here, or from a dependency with a licence on the allow list
  (MIT, Apache-2.0, BSD, ISC, MPL-2.0, 0BSD, Unlicense).
- The reference folder outside this repository is for checking behaviour.
  Anything reused keeps its notice in `THIRD_PARTY_NOTICES.md`.
- Never open code under a commercial or source-available licence.
- The dashboard is our own design. Do not copy another product's text, icons,
  illustrations or layout pixel for pixel.

## How work is done

- One feature or fix per branch, named `type/short-description`.
- Conventional commits, one line, plain words. No body, no co-author.
- No file, branch or commit names another project, a client or an AI
  assistant. `bun run guard` refuses them.
- A fix starts with a test that failed before it.
- A query is proven on a real PostgreSQL, a screen in a real browser, a
  provider against a real server or a recorded contract. Say which.
- Never delete, skip or weaken a test, and never bypass a hook.
- Read the current documentation of a library before calling it. Never write a
  version number from memory. Do not add a second library for one purpose.
- Every text a person reads is in the message files, in English and Arabic.
- Generated files (the contract, the clients, migrations) are generated, never
  edited by hand.

## Checks

| Command                    | When                                  |
| -------------------------- | ------------------------------------- |
| `bun run accept <feature>` | while building that feature           |
| `bun run verify`           | before every commit                   |
| `bun run verify:full`      | before a phase is handed to the owner |

After a failure, re-run only what failed.

## Report

End with what you built, what you ran and its result, and what you did not
verify. "I could not test this against the real provider" is a good sentence.

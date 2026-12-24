# Working in this repository

Hirz is an open-source secrets manager: a Bun and TypeScript monorepo with an
API with its worker (`apps/api`, Hono), a dashboard (`apps/web`, Next.js), a
CLI (`apps/cli`), the public landing page (`apps/site`, plain files made by
Next.js) and shared packages, on PostgreSQL. The modules that other
programs load to sign are Rust (`native`).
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

## Skills

| When                                                                                                                    | Skill             |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Adding or changing a route of the API, its query, its body, its answer or an error code                                 | `add-route`       |
| Adding or changing a table, a column, an index or a constraint                                                          | `write-migration` |
| Reading or writing the database, or adding search, sorting or paging                                                    | `write-query`     |
| Adding a right, a role or a rule, or when somebody sees or may do too much or too little                                | `permissions`     |
| Something changes state, or a screen or a program still shows the old value                                             | `change-state`    |
| Showing a list of records in the dashboard                                                                              | `add-table`       |
| Adding or changing a page, a dialog or a form of the dashboard                                                          | `add-screen`      |
| Connecting to another service: a sync, a rotation, dynamic credentials, a certificate authority or an identity provider | `add-provider`    |
| Deciding which test proves a change, or writing one                                                                     | `write-test`      |
| Something does not work as it should                                                                                    | `fix-bug`         |
| Behaviour, a setting or a command changed, or a page of the documentation is written                                    | `write-docs`      |
| Adding, updating or removing a package or an image                                                                      | `add-dependency`  |
| Touching encryption, keys, tokens, signatures or anything random                                                        | `cryptography`    |

## Where code comes from

- Written here, or from a dependency with a licence on the allow list
  (MIT, Apache-2.0, BSD, ISC, MPL-2.0, 0BSD, Unlicense and their kind; the full
  list is in `tools/licences.ts`).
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
| `bun run native`           | after a change in `native`            |
| `bun run verify:full`      | before a phase is handed to the owner |

After a failure, re-run only what failed.

## Report

End with what you built, what you ran and its result, and what you did not
verify. "I could not test this against the real provider" is a good sentence.

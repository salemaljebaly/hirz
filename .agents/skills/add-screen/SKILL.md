---
name: add-screen
description: Use when adding or changing a page, a dialog or a form of the dashboard.
---

# Add a screen

1. Look at two screens beside it first, then build from `apps/web/components/ui`.
2. Add the page to `apps/web/components/shell/navigation.ts`. The sidebar and the
   keyboard palette both read it.
3. Read with `useApi`, change with `useChange`. A problem is told once.
4. Hide what the person may not do, with `can(...)`. The server refuses it anyway.
5. Waiting, empty, refused and failed are four different states.
6. Every word goes to both files in `apps/web/messages`. Names, commands and codes
   are `dir="ltr"`. Use `start` and `end`, never left and right.
7. Colours come from the tokens in `apps/web/app/globals.css`.
8. Everything that opens over a page is a `Drawer`: a form, the details of one thing,
   a question (`Confirm`), and what is shown once. A flow stays in the one it began in.
9. Put fields side by side with the class `fields`. It keeps them on one line when a
   name needs two.
10. Add the page to `tests/browser/tour.test.ts`. It checks both languages, both
    themes, a phone, accessibility, and every form that the page opens.

One main action per screen. Say what happens, not how it is built.

```bash
bun run --filter @hirz/web build
bun test tests/browser
```

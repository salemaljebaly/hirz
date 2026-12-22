---
name: add-table
description: Use when showing a list of records in the dashboard.
---

# Show a list

- Use `Table` from `apps/web/components/ui/table.tsx` with `usePages` from
  `apps/web/lib/api.ts`. Never draw a list that can grow without paging.
- The first column holds a real button or link, so the keyboard can open the row.
- Give it an `empty` that says what this is for and offers the first action.
- Hundreds of rows on one screen are drawn virtually, as in
  `apps/web/components/secrets/matrix.tsx`.
- The search asks the server, unless the whole list is already there.

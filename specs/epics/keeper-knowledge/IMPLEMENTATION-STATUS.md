# keeper-knowledge (KE) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KE1 — people and companies fill themselves | | |
| KE2 — tasks in one place | | |
| KE3 — used and shared | | |

## Departures from the design

- `kp_role_databases` calls the database's id `page_id` and has a fourth role,
  `home`, for the page that holds the three (KE-1).
- `state` is only what the member asked for. "Gone" is asked each time rather
  than stored, so a database restored from the trash is on again (KE-1).
- When a role gets a new database, or one the member had, Keeper adds the
  columns that link it to their other databases, in both. Otherwise a person
  and their company could not be linked. If the old column is still there, the
  new one is called "People 2" (KE-1).
- A database others can open is refused until the member says yes (409
  `database_shared`): what Keeper fills would be shown to them (KE-1).

## KE-1 — as built

- Migration `580_pages_knowledge`. Routes, columns and views as in
  `apps/pages-worker/docs/overview.md`.
- Home offers the databases once, to someone who can make pages and has none.
  Nothing is filled yet: that is KE-2.
- A builder cannot restrict a workspace page they made, but does have full
  access to their own *Knowledge* page: it is made restricted to them.

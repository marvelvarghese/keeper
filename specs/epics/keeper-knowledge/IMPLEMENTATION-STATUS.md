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

- Filling is the sweeper's alone, not Stop's, so it follows a recording by up
  to two minutes (KE-2).
- **Off in prod.** KE-A says the privacy page must cover this first, and there
  is no privacy page yet. `KNOWLEDGE_FILL` is `on` in stage and `off` in prod;
  Home and Settings say nothing of filling where it is off (KE-2).
- The app now sends the member's address in the calendar and the day the event
  was on for them: neither can be told from what a meeting kept before (KE-2).
- `kp_row_page_links` arrives with KE-2, not KE-3: who was at a meeting must be
  kept when it is read. It has `at`, the meeting's end, to order by.
- KE-2 has an edge route and app screens its contract did not list, for the
  member to agree to past meetings.

## KE-2 — as built

- A meeting is read once its recording is over (`ready` or `failed`) and it came
  from a calendar event. One that ended over a day ago, or before the member had
  the databases, is a past meeting.
- pages-worker writes at most six rows a request, and is asked again until done.
  A failure is tried again after 2, 4, 8… minutes, six times in all.
- A mark that Keeper made a row outlives the row's purge, so a person removed
  for good is not added by the next meeting. The mark is an id and a hash.
- Free mail is a fixed list; `acme.co.uk` is Acme by a short rule, not a list
  of every ending.
- Not handled: a company's subdomains are companies of their own.

## KE-1 — as built

- Migration `580_pages_knowledge`. Routes, columns and views as in
  `apps/pages-worker/docs/overview.md`.
- Home offers the databases once, to someone who can make pages and has none.
  Nothing is filled yet: that is KE-2.
- A builder cannot restrict a workspace page they made, but does have full
  access to their own *Knowledge* page: it is made restricted to them.

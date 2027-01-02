# keeper-knowledge (KE) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KE1 — people and companies fill themselves | KE-1, KE-2 and KE-3 merged and checked on stage; KE-2's filling is off in prod | #189, #211, #214, #251 |
| KE2 — tasks in one place | KE-4 and KE-5 merged and checked on stage | #215, #271 |
| KE3 — used and shared | KE-6, KE-7 and KE-8 merged and checked on stage | #216, #225, #230 |

No milestone is closed: that needs prod, where nobody can sign in yet.

## What was seen on stage, and what was not

Stage, 2026-12-23, throwaway accounts and made-up people.

| "Done when" | Seen | Not seen |
|---|---|---|
| Two outside attendees add two people and a company, linked to each other and the meeting | Three people and one company from one recording | |
| The next meeting adds nothing new, and a typed job title stays | Yes | |
| Another member, the owner included, cannot find the rows by search, link or chat | Search and link | Chat: it needs a model key on stage |
| An action item becomes a row with owner, due date and a link to where it was said | From notes written by hand | Enhance adding them by itself: it needs a model key |
| Every open to-do is in Tasks, and Home shows one list | Yes, for a member with a Tasks database: 130 to-dos made before the deploy became 130 rows, with their ids, words, days and the five finished ones | One that came from a meeting: it needs a model key. That `kg_todos` is no longer written was seen in the answers and the tests, not in the table |
| A brief shows who is coming, the last meeting and what is open | Yes | Points written by a model |
| Two members share one person to a teamspace: one row, no private notes | Yes | |

A person's page shows their meetings, the pages that mention them and their
company. Their tasks are in Tasks, by *Person*; only a company's page has a
column for its tasks.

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

- Mentions are not stored in `kp_row_page_links`: they are read from `kp_links`,
  and only a removed one is kept there (KE-3).

- With a Tasks database, the member's own items go there **instead of** the
  to-do list, not to both. Without one the list is as it was. Agents' Enhance
  still uses the list (KE-4).
- Which teamspace's meetings use a teamspace database is set in the teamspace's
  settings, by someone who can edit there, not per meeting (KE-4).

- The brief needs a table (migration 740), so KE-6 touches db, db-migrate,
  pages-worker, api-edge and the SDK as well as what its contract lists.
- On Home it is under the **next** meeting, not every meeting of the day (KE-6).
- Your day counts tasks as well as to-dos, since action items go to Tasks (KE-6).

- Only the fields Keeper knows can be shared: name, address or domain, company,
  role, last met. A column the member added stays private (KE-7).
- A shared company is made in the teamspace with its name and domain only; a
  person's company without a domain is not shared, since it could not be found
  again (KE-7).
- A meeting in the teamspace updates rows that are there. It does not add
  people: who is shared is a member's choice (KE-7).

- `find_person` and `find_company` ask pages-worker's own route rather than
  running `query_database`: that way one check decides what a connection sees of
  the row, its values and its links (KE-8).
- Turning About me on is one choice for both Enhance and the chat (KE-8).

## KE-9 — as built

- `POST …/meeting-briefs` takes `title` in place of `event`, and `names`; the
  answer adds `promised`, `waiting`, `questions` (three each) and `unfinished`
  (two). No table, no model, no new permission: the calendar is the one a
  member connects (KG-15), read-only as before.
- pages-worker reads the notes, tasks and pages in one call, as the member
  (`src/knowledge/remember.ts`); what of it is worth a reminder is
  meetings-worker's (`src/brief/remember.ts`). The request makes fewer calls
  between Workers than KE-6's did.
- KE-6's points are as they were: for people from outside, or when asked.
- Home shows the next meeting today; with none left, the next one within three
  days, and only when something was left open for it.
- An action item that was given to someone who is not coming is left out. A box
  with nobody's name on it is the member's.
- Section names are known in English only, as Enhance writes them. Boxes,
  to-dos, questions and unfinished pages work in any language.
- Not shown: to someone else. A line is not ticked from the brief; it opens its
  page.
- A to-do deleted by the member, when it was the only one from the latest notes,
  comes back as the line it was made from, until there are newer notes.
- A box that names someone Keeper does not know to be coming ("Vikram: send the
  logo", when the invite has only an address) is shown as it is written, among
  the member's.
- **Independent review** before the merge: no leak; an unused notepad hid the
  last real notes, another's task in the member's own Tasks was shown as the
  member's, "1:1" with one matched "1:1" with another, and names with vowel
  signs were cut. All fixed, with tests.
- Until a member connects a calendar, only meetings made by hand are known, and
  only once their page is open.

## KE-8 — as built

- About me is given to Enhance as data with a rule never to repeat it in the
  notes. That is an instruction to a model, not a guarantee: a member who writes
  something there that nobody may read should leave it off. The setting is off
  until they turn it on.
- Only the caller's own page is read, and never for an agent. At most 4,000
  characters of it.
- A draft goes to the end of the page and turns nothing on.
- A connection limited to a page tree finds someone only when the tree holds
  them, and is shown only values and links inside it.
- About me is always restricted to its member, whatever becomes of the page it
  stands in. If the member opens it to others, Keeper does not read it and
  writes no draft there, and Settings says so. Pages in a
  copy made from a template keep their own restriction, for whoever copies.
- An agent connection that may open all of the member's pages can open this one,
  as any private page, whether or not Keeper may use it. Keeper itself never
  gives it to an agent.
- Turned off while an answer is being written, that answer still has it. It is
  deleted with the run. A synced block on the page is read with what others
  wrote in it.
- **Independent review** by someone who had not seen the code: one high (sharing
  Knowledge after About me was made shared that too) and three medium (find
  failed over 48 bytes on D1, missed names with a capital like É, and the draft
  overlooked the member's meetings in a busy workspace), and one more medium in
  the next check. All are fixed and tested, with most of the low ones. Left: finding someone takes many small
  queries when a database has many relation columns.
- **Checked on stage**: another member can neither open nor find it, also after
  Knowledge is shared with them and in a copy made as a template; Settings turns
  it on and off at 1280 and 375 px; an agent finds a person by name or address
  and a company by domain, one limited to a page tree finds nothing outside it,
  and a teammate's finds nothing. Not checked: what a model makes of it, and a
  draft, which answers that no model is set up.

## KE-7 — as built

- Where two values differ, neither is chosen to begin with. The address is
  always sent and never replaces another; of two last-met days the later stands.
- *Last met* is not ticked by itself: it says when the member met them.
- A meeting's page that is closed to some of the teamspace updates nothing there.
- A teamspace's People that is closed to a member is neither replaced by set-up
  nor shared to by them.
- Merging refuses, and says why, when a row has pages inside it, is shared on
  its own, or is linked to a page the member cannot change.
- Merging copies the other's notes whole to the end of the page, with their
  comments and files, unless the page has all of them already. The row in the
  trash keeps its own. Restoring it undoes what the merge remembered: addresses,
  shares and mentions. What was copied stays, and tasks, meetings and links that
  moved are not moved back; the dialog says so.
- Someone may be writing on either while they are merged. The live room saves
  first (`POST /internal/rooms/{org}/{page}/save` in sync-worker), and what was
  copied is held against what is there before and after the other goes to the
  trash. If it changed, the other comes back and it goes round again, up to four
  times, then says to try later. A line changed in between is changed in its copy
  too when this same request made the copy and nobody touched it; else the new
  wording is added. Merging never takes anything off the page that stays, so
  after a refused merge a line may be there in two wordings, or although it was
  taken off the other. Merging the other way round after a refusal doubles notes. A value of either
  row that changed since the dialog showed it is asked about again.
- A merge that stopped with the other in the trash, not all of it copied, brings
  it back when it is asked for again.
- Reminders come along for whoever set them. An icon or a cover comes along
  where the row that stays has none.
- Not carried: the other's version history, its icon or cover where both have
  one. Of a comment edited in both places after a refused merge, the later edit
  stands. Restored after a merge, the other has its reminders again, as their copies
  do: both are sent.
- A link between the row that goes and a row in the trash stays with them.
- **Checked on stage** (2026-12-23, throwaway accounts, made-up people): sharing,
  what a teammate sees and does not, choices, a duplicate offered, merged and
  restored (11 of 11); both dialogs in the app at 1280 and 375 px; and three
  merges while someone kept writing on the other page, each refused with every
  line still there. A merge took 8 to 9 seconds. Not checked: prod, where nobody
  could sign in, and comments, files and reminders on stage.
- **Independent review**, four rounds before the merge: no leak in sharing, and
  the purge is as it was for pages never merged. In merging, five high, sixteen
  medium and a number of low findings, most of them after an undo or a stop half
  way. Every high and medium one is fixed, with a test in
  `tests/pages-worker/src/knowledge-merge.test.ts`. A fifth
  round, by someone who had not seen the code, found no high one and three
  medium: what is written on either row during the merge, two rows merged into
  one at once, and other people's reminders. Checking those fixes, the same
  reviewer found five more medium: a line being typed was doubled, the last
  words in the live room, a page made inside the row meanwhile, a value changed
  while the dialog was open, and a stop with the row in the trash. One of those
  fixes could take a line off the page that stays (high); it was found in the
  next check and is gone, with four medium ones; the check after that found one
  more medium, a line emptied on the page that stays after a refused merge. The
  last full round found nothing that loses or hides notes, and one medium: a
  name, company or icon set in the same moment was replaced. All are fixed and
  tested.
- A row with more than 200 links of its own may be refused a merge with a row of
  another company. Nothing is lost.
- meetings-worker now waits for `db-migrate` on main, as pages-worker does.
  Left, all low: a
  member who can edit in a teamspace is told that its People is closed to them
  (on purpose); links to rows in the trash, above; a link refused late leaves the
  other row there with some values copied already; and a company restored from
  the trash may count a person who has moved on.

## KE-6 — as built

- Points come from the notes of the last three meetings with these people, or
  with their company when none of them was met before. Nobody known: the
  member's own last meeting of the same name.
- Without a notes model key there are no points; who, last time and tasks stand.
- A promise made after the points were written is not in them until the invite
  changes. Open tasks and last time are always current.
- In a workspace of over 2,000 people nobody counts as from outside, so a brief
  is shown only when asked for (as in KE-2).
- At most ten people, five tasks and thirty written briefs a member a day.

## KE-5 — as built

- **No Tasks database is made for a member who has none.** Design §4 makes one;
  KE-E says they come from an offer. Without one Home's list stays the plain
  list, and the offer to make them says what is to do goes there. So `kg_todos`
  can only be dropped once it is decided what becomes of those lists.
- There is no switch per member. Each to-do is marked when its copy has been
  counted (`moved_at`), and the list is Tasks with whatever is not marked yet.
  What cannot be moved now stays on the plain list and is tried again.
- The list is answered first and the copying runs after it, at most 100 to-dos
  for one look; the rest follow the next. Two looks at once do not copy the same
  one (`moving_at`). One changed while being copied is copied again; the copy of
  one deleted meanwhile is taken out.
- Whether others can open the database is checked again in the write itself, for
  the move and for quick add. A yes given before KE-5 was about what meetings
  add, so migration 881 takes it back for Tasks and Settings asks again.
- A to-do stands for a task its meeting made already only when the words are the
  same, that task is not in the trash, and both are done or both are open. One
  too many can be seen; one too few cannot.
- When a copy was made and not marked, what was changed last holds.
- In the member's own Tasks the due day and status are the columns Keeper writes;
  in other databases the first of their type.
- The source of a to-do whose meeting the member can no longer open is a link
  without the meeting's name.
- The row's id is the to-do's own, so it is copied once and keeps its id.
- To-dos are private: nothing goes to a Tasks database others can open unless the
  member agreed to it being shared. Settings now asks that for Tasks too, and
  says it covers what they add on Home.
- Turned off or deleted, it is not made again. New to-dos go to the plain list,
  and move when it is on again. What was in a deleted one went with it.
- The move sets off no automation and is in no history: it is not news.
- Home's *My tasks* is gone as a second list. Its tasks are in the one list and
  can be ticked there: the first status property's first *Complete* option, or
  the first checkbox. Ticking off again sets the first *To-do* option.
- "Done today" is a finished task the member changed last, today. A finished one
  they edit is on the list again that day.
- Enhance through an agent still writes the plain list; the member's next look
  at Home moves it, unless that meeting made the same task already
  (that first look then shows both).
- A Tasks database (or any of the three) deleted for good can be set up again: it
  is a new one. Before, its used id made that fail.
- Until pages-worker is on the new version too, the plain list answers alone.

**On stage, 2026-12-24.** Adding, changing, ticking and deleting work through the
edge; a second look copies nothing; one deleted for good stays away; turned off
and on again; a shared Tasks database got nothing; a member without one kept the
plain list. Home was used at 1280 and 375 px. Migrations 880 and 881 are on both
databases. Prod was not tried signed in.

Median of 15, in milliseconds:

| | Before | KE-5 |
|---|---|---|
| The list Home reads (before: to-dos and *My tasks* together) | 279 | 379 |
| Add | 622 | 2663 |
| Tick | 607 | 2244 |

**Not met:** design §4 says Home's list keeps its speed, and it does not yet.
Adding and ticking write a row now, as in a database, where the same day a row
took 1471 and a status 1544. The reads around the write were more than needed
and one after another; they now run side by side, to be measured once live. What
any row costs is left. Home shows an add and a tick at once, and a new to-do can
be ticked before it is saved: that is sent when it is.

## KE-4 — as built

- The items offered are read from the page as it is, so one a person rewrote is
  offered as they wrote it, and one they deleted is not offered.
- Due is filled only when the item states a day ("by Friday", "14 January",
  "2027-01-14"), in English. "Next Friday" is left empty: people mean two days.
- Two items are the same task when four fifths of their words match, or when
  they name the same moment and three tenths do. A rewording beyond that is
  offered or added as a new task.
- Person is set when the item's first name is one person of the meeting, or the
  meeting had one person; Company when it had one.

## KE-3 — as built

- One list, at most 100, a page once: a meeting whose notes mention the person
  is a meeting. A mention is dated by when its page last changed, since when it
  was written is not known.
- The list says nothing of links the reader may not open, not even how many.
- It takes the place of the backlinks on those rows only.
- Last met is filled by KE-2, by the same rule as every value.
- Links on a row's own page said "Untitled" and could not be changed there. That
  was so for every database, and is fixed (#251), checked on stage.

## KE-2 — as built

- A meeting is read once its recording is over (`ready` or `failed`) and it came
  from a calendar event. One that ended over a day ago, or before the member had
  the databases, is a past meeting.
- pages-worker writes at most six rows a request, and is asked again until done.
  A failure is tried again after 2, 4, 8… minutes, six times in all.
- A mark that Keeper made a row outlives the row's purge, so a person removed
  for good is not added by the next meeting. The mark is an id and a hash.
- A database that others can open since it was made gets nothing more until the
  member says yes in Settings.
- In a workspace of over 2,000 people nobody is added: who is a colleague
  cannot be told.
- **Before turning it on in prod:** besides the privacy page, members who made
  the databases while it was off saw an offer that does not mention meetings.
  Ask them first, or fill only databases made after the switch.
- Free mail is a fixed list; `acme.co.uk` is Acme by a short rule, not a list
  of every ending.
- Not handled: a company's subdomains are companies of their own.

### Independent review of KE-2

No high-severity finding. Each one fixed has a test.

| Finding | What was done |
|---|---|
| Medium: someone removed for good came back if the member had made the row, or had changed the address | A purge leaves the mark for the address the row has then |
| Medium: a 404 from a failed check, or during a deploy, counted as done and lost the meeting | Tried again like any failure; one given up on is offered with the past meetings |
| Medium: when the member's own address could not be read, colleagues became strangers | Asked again later |
| Medium: filling went on after the databases were opened to others | It stops until the member says yes |
| Low: names of restricted rows were kept in `database.row.updated` events | "A restricted page", for every such event |
| Low: Settings said Keeper adds people when both databases were off | Said only when one is on |
| Low: a member's past meetings held up everyone's new ones, and the query read every meeting | New ones first, and an index |
| Low: past 2,000 members, colleagues counted as outsiders | Nobody is added there |
| Low: turning the flag on in prod would fill for people who were not told | Listed above, to settle before it is turned on |

## KE-1 — as built

- Migration `580_pages_knowledge`. Routes, columns and views as in
  `apps/pages-worker/docs/overview.md`.
- Home offers the databases once, to someone who can make pages and has none.
  Nothing is filled yet: that is KE-2.
- A builder cannot restrict a workspace page they made, but does have full
  access to their own *Knowledge* page: it is made restricted to them.
- **Verified on stage, 2026-12-23**, with throwaway accounts: two set-ups at
  once made one set; a person linked to a company showed on both; the
  workspace's owner and someone outside it got a 404 for the page and People, and
  the owner's search and audit log named none of it; a renamed column was found, a
  deleted one skipped, a deleted database off and on again when restored; an open
  database was refused until restricted. In the app: Home's offer, the page and
  Tasks. Settings → People and tasks was
  opened there with KE-8. **Not checked:** prod, where nobody can sign in.

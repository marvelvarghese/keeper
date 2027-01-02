# keeper-knowledge — design

## 0. What exists

- Databases whose rows are pages, two-way relations, rollups, *My tasks* from
  person properties (`kp_row_people`), restricted pages, teamspaces.
- `kg_meetings.calendar_event` holds attendees (name, email, response) and is
  shown only to the meeting's creator (`present.ts`).
- Action items: `enhance/todos.ts` parses them and puts the member's own into
  `kg_todos`, which only Home reads.
- `kp_links` records which page mentions which.

## 1. The databases

One restricted page, *Knowledge*, granted to the member, holds three databases:

| Database | Starts with |
|---|---|
| People | Name, Email, Company (relation), Role, Last met, Notes are the page |
| Companies | Name, Domain, People (the other side), Tasks (relation), Last met |
| Tasks | Name, Status, Due, Assignee (person), Person, Company, From (link to the moment) |

Everything in them is the member's to change. Keeper remembers what it needs by
id:

```
kp_role_databases (org_id, owner, role, database_id, columns JSON, state)
  owner   usr_… or prj_… (a teamspace, KE-4 and KE-7)
  role    people | companies | tasks
  columns { email: "prop_…", company: "prop_…", … }
```

A column missing from the map, or deleted since, is skipped. A deleted database
sets `state = off`, and Keeper does not make another until asked.

## 2. Filling

After a recording ends, meetings-worker sends pages-worker one internal request,
as the member, from the same background work that writes the notes (the sweeper
retries it):

```
POST /v1/organizations/{org}/knowledge/fill      (no edge route)
{ meetingPageId, at, people: [{ name, email }], tasks: [...] }
```

- **Who is a person.** Attendees except the member, anyone in the workspace or
  at the member's own domain, rooms and resources, and addresses like
  `no-reply`. More than 25 attendees fills nobody: it is an event, not a
  meeting.
- **Which company.** The email's domain, unless it is on a fixed list of free
  mail providers. The name is the domain without its ending until changed.
- **Matching.** First an existing row whose Email (or Domain) equals it, any
  case. Otherwise a new row whose id is derived from the database and the
  address, as KU-4 derives ids. Two meetings at once then make the same row.
  If that id exists in the trash, the member removed it, and it stays removed.
- **Values.** `kp_row_fills (row_id, property_id, value_hash)` records what
  Keeper wrote. It writes when the cell is empty and has never been filled, or
  when the value still hashes to what it wrote. So a value the member cleared
  stays cleared.

Filling sets off the member's automations as any row does.

## 3. Linked meetings and notes

```
kp_row_page_links (org_id, row_id, page_id, kind, source, removed_at)
  kind   meeting | mention
```

Meetings are written by the fill; mentions are read from `kp_links`. A row's
page shows both under *Linked*, newest first, each checked for the reader. A
removed link is kept with `removed_at`, so it is not put back.

Rejected: a Meetings database with each meeting a row. A page lives in one
place. A meeting in a teamspace would have to leave it to be a row in a private
database, and the relation is what is wanted, not the move.

## 4. Tasks

Action items keep the shape Enhance gives them. The member's own go in; others'
are listed under the notes with a tick each. *From* links to the moment. The
once-per-meeting rule of `kg_todos` (meeting, normalised text) becomes the
derived row id.

**The move (KE-5).** For each member who has a Tasks database (none is made
unasked, KE-E): copy every to-do as a row with the to-do's own id, count them
there, then mark those as moved. The to-do routes read and write both. What is
not yet moved stays on the old list. Re-running copies nothing twice.
`kg_todos` is dropped later, in its own migration.

Home's list keeps its speed: it reads *My tasks*, and quick add writes one row.

## 5. Briefs

Your day (`day/compose.ts`) gains, per meeting with an outside attendee: the
people (from the member's People), the last meeting and its decisions
(`next.lastTime` exists), open tasks linked to the person or company, and up to
three points from the model over those sources only. Each point has a link. With
no history the brief is the attendee list, and nothing is invented.

**What was left open (KE-9, the owner, 2027-01-02).** Notes come back on their
own before a meeting: what the member said they would do, what the others did,
open questions, and a page that is not finished. Between colleagues too, and
then only when there is any of it. No model reads or writes them: each line is
one of the notes' own, with its page.

- *Which meetings*: the member's own of the last 180 days that were of the same
  series, or with the same people (a quarter of all who were at either were at
  both). One made by hand has no invite and is known by its title.
- *How long*: a line of a list cannot be ticked, so it comes from the latest
  notes only. A box comes back until it is ticked, a to-do until it is done.
- *Unfinished*: a page those notes link to, or the member's own of the last 30
  days that names who is coming, with a box to tick, a heading with nothing
  under it, a TODO, or nothing in it.

## 6. Sharing with a team

A teamspace can have its own three databases (`owner = prj_…`). Sharing a
person copies chosen columns into the teamspace's row, matched by address, and
links the private row to it. It is a copy because moving the row would move its
page, which holds private notes, and its history.

When the shared row exists, each value that differs asks: keep theirs, use
mine. After that the shared row fills only from meetings whose page is in the
teamspace.

## 7. About me, and agents

*About me* is a page in Knowledge. Enhance and the chat include it when the
member turns that on. MCP gets `find_person` and `find_company`, which are
`query_database` plus Linked, under the connection's scope.

## 8. Out of scope

Looking people up on the web, photos and job titles from other services,
reading email, deal pipelines, scoring people.

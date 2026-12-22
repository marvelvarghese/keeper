# keeper-databases (KD) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KD1 — the database resource | KD-1 to KD-4 merged | #119, #120, #121, #122 |
| KD2 — the table view | done: KD-5, KD-6 merged | #123, #124 |
| KD3 — board, list, calendar and the row page | done: KD-7, KD-8, KD-9 merged | #125, #126, #127 |
| KD4 — inline databases, My tasks and agents | done: KD-10, KD-11, KD-12 merged (stage and prod checks pending) | #129, #130, #131, #133 |

## KD-1 — as built

- Migration `360_pages_databases`: `kp_databases`, `kp_db_properties`
  (unique name per database, any case), `kp_row_values` (with `sort_text`
  COLLATE NOCASE and `sort_num`, indexed per database and property),
  `kp_row_people`, `kp_db_views`, and `kp_pages_database_rows_idx`.
- `@saas/db/databases`: `createDatabasesRepository` (databases, properties,
  views, values, row people), `checkValue` and `typedColumns` (design §1.1);
  `@saas/db` now depends on `@saas/contracts` for the types.
- `@saas/contracts/databases`: the fifteen property types, view types,
  status groups, options, values, filters, sorts, view config, rows, the query
  request and response, and the two error codes.

## KD-2 — as built

- `POST /pages` takes `kind: "database"` (and `inline`): the page, its
  `kp_databases` row, a Status property (Not started, In progress, Done in
  the three groups) and a Table view showing the title and Status.
- pages-worker `src/handlers/databases.ts`: `GET /databases/{id}`,
  properties and views (list, add, update, delete), `POST …/rows`, and
  `PATCH /pages/{row}/values`; every route goes through
  `requireDatabaseAccess` (role on the database page, an agent's scope, no
  writes in the trash).
- Rows are pages of kind `row` with `parent_id` and `database_id` the
  database: the tree and `has_children` leave them out; trash and restore
  take them with their database.
- Changing a select, multi-select or status property's options rewrites its
  values' typed copies and drops removed options in a few statements
  (`optionRewriteStatements`).

## KD-3 — as built

- `POST /databases/{id}/query` (`src/databases/query.ts`): `{ viewId }` or
  `{ filter, sorts }`, `limit` 1–100, an offset `cursor` tied to its query,
  `count`. Every operator of §1.2 on the typed copies, each condition an
  `EXISTS` on the row's value; lists as one `json_each` parameter; groups two
  levels deep, at most 20 conditions and 3 sorts; empty values sort last.
  The largest filter binds 67 parameters, under D1's 100 (tested).
- Over 5,000 seeded rows a two-condition filter with a sort answers its
  first page as a brute-force filter does, reading the rows from
  `kp_pages_database_rows_idx` and each value by its key.

## KD-4 — as built

- The edge forwards `/databases/{id}`, its `properties`, `views` (and one
  of each), `rows` and `query`, `/pages/{id}/values` and `/my-tasks` to
  pages-worker, each an anchored pattern with its methods; any other path
  under them is a 404 at the edge.
- `client.databases` in `@saas/sdk` covers every route, typed from
  `@saas/contracts`.
- `tests/api-edge/scripts/database-query-timing.mjs` creates a database
  with 5,000 rows on stage and times a two-condition query (limit 300 ms).
  It needs a signed-in token, so it has **not been run yet**.
- `GET /my-tasks` reaches pages-worker, which answers 404 until KD-11
  builds it.

## KD-5 — as built

- A database page shows its title, then a tab per view, then the table
  (`components/databases/`): property names with type glyphs, a column menu
  (rename, options, number format, hide in view, delete), a + that adds a
  property of any of the fifteen types, "New" at the foot.
- Every cell edits in place: typed values in a field (checked first in
  `lib/database-values.ts`), select, status and multi-select in an option
  menu with "Create …", date in a popover with an optional end, person from
  the workspace's members, checkbox on click, files uploaded to the row page.
  Edits change the cached row at once and are put back if the API refuses.
- The table mounts only the rows in view (33px each) and asks for the next
  100 when the window comes within 30 rows of the end.
- "Database" in the slash menu and "New database inside" in a sidebar page's
  menu make a database inside that page and open it.
- **Not checked on stage yet:** the 5,000-row open time, 375px and dark mode
  need a signed-in browser.

## KD-6 — as built

- The view bar (`components/databases/view-bar.tsx`): a tab per view; the
  open tab's menu renames it, moves it left or right and deletes it (not the
  last). Filter, Sort and Properties on the right, then New.
- Filter builds conditions per property type, joined by and or or, with the
  operators the query accepts; a condition saves once it can run. Sort takes
  up to three keys. Properties hides, shows and reorders columns. Active
  filters and sorts show as pills under the bar and open their editor.
- The logic is `lib/database-filters.ts`, tested in jest
  (`database-filters.test.ts`).
- **Not checked on stage yet:** two views keeping different filters and
  columns after reload needs a signed-in browser.

## KD-7 — as built

- Board (`components/databases/board-view.tsx`): a column per option of the
  group property (the view's, else the first status, else the first select),
  in option order, with counts, then No value. Drag a card to another column
  and its value changes at once; within a column, with no sort, it lands
  between its neighbours (`PATCH /pages/{id}` with `afterId`/`beforeId`).
  New at a column's foot makes a row with that value. Group in the bar picks
  the property and hides empty groups.
- List (`list-view.tsx`): one line per row, icon, title, its visible
  properties right-aligned in faint text; virtualised like the table.
- The board's logic is `lib/database-board.ts`, tested in jest.
- **Not checked on stage yet:** a drag holding after reload.

## KD-8 — as built

- Calendar (`components/databases/calendar-view.tsx`): a month grid, Monday
  first, by the view's date property (else the first one; the bar picks
  another). A row sits on its start date and spans to its end date, in lanes
  so bars do not overlap; three lanes show, then "+n more". Today and the
  month arrows move it.
- Each month asks only for its own days: the view's filter and a `within`
  on the date property, up to 500 rows. "No date" counts the rest and lists
  them; drag one onto a day to date it.
- Dragging a row to another day keeps its length and time of day; New on a
  day makes a row on that date.
- The grid and bar logic is `lib/database-calendar.ts`, tested in jest.

## KD-9 — as built

- Clicking a row in any view (the table's Open, a card, a list line, a
  calendar bar) opens the peek (`components/databases/row-peek.tsx`): from
  the right, half the width on a wide screen and all of it on a phone, with
  the row's title, its properties as label/value rows that edit in place,
  then its body in the page editor. Escape or × closes it; the expand
  button opens the row's own page.
- The address carries `?peek=pg_…`, so a peek survives a reload and can be
  shared.
- A row's own page shows the same properties between its title and its
  body.
- A property edited in the peek changes the open view at once: the peek and
  the views share one cache.

## KD-10 — as built

- The block: `DATABASE_BLOCK_CONFIG` in `@saas/blocks` (`type: "database"`,
  `content: "none"`, props `databaseId`, `viewId`), registered by the app's
  editor (`components/editor/schema.tsx`, which renders the inline database)
  and by the server schema pages-worker's `doc/editor.ts` builds. The schema
  is version 3 (fixture `schema-shape-v3.json`); a page that holds one needs
  version 3, so an app of version 2 may read it but not save it.
- It projects as a `kp_blocks` row of type `database` with its props; an
  append beside it leaves it (tested). Markdown, and so MCP's `get_page`,
  writes it as a link to the database page.
- The inline database (`components/databases/inline-database.tsx`): its
  title links to the database page, then the view bar and the view, the
  table ten rows at a time with "Load more"; a row opens on its own page.
  Deleting the block keeps the database, a child page of the host page.
- **Shipped in two deploys** (KD-D): #129 put the block in both schemas
  with "Database – inline" off (`INLINE_DATABASE_IN_SLASH_MENU`); once it
  was live on stage and prod, #131 turned it on.

## KD-11 — as built

- `GET /my-tasks` (`apps/pages-worker/src/handlers/my-tasks.ts`): one
  statement from `kp_row_people (org_id, user_id)`: the caller's rows, not
  trashed, in databases not trashed, not in a Complete status (when the
  database has a status property) and not checked (its first checkbox, when
  it has no status), ordered by the database's first date property, then
  last edited, 50 at most. Each with its database's title, its due date and
  its status option. A member only; an agent gets 404.
- Home (`components/home/home-tasks.tsx`) lists them under Recent pages:
  status dot, title, database name in faint text, due date on the right
  ("Today", "Tomorrow", "Dec 30"), overdue in the late colour. With no
  tasks the section is absent. A task opens its database with the row in
  the peek.
- **Not checked on stage yet:** a row moved to Complete leaving My tasks
  (tested against the routes; the browser check needs a signed-in session).

## KD-12 — as built

- Five MCP tools (`apps/mcp-worker/src/database-tools.ts`): `get_database`
  (properties with types and options, views, row count) and
  `query_database` (a Markdown table with row ids, 50 rows a call, by filter
  and sorts or a view) for every connection; `create_row` (values and an
  optional Markdown body), `update_row` and `add_property` for write
  connections only.
- Values and filters name properties and options by name or id, in any case
  (`database-values.ts`); an option that does not exist is refused, never
  created; dates are ISO only; files and computed properties are not
  written. Names, titles and values come back inside a `<keeper-database>`
  envelope, escaped like the others.
- The manifest test pins the 24 tools' names and schemas; a read connection
  is refused the three writes (tested).
- An independent review found that pages-worker refused every POST from a
  read connection, the query included; now `POST …/databases/{id}/query` is
  allowed to read connections (it only reads; the handler checks read access
  and scope). Fixed with it: errors that name properties and options come
  inside the envelope with their names cleaned; a bare condition is a group
  of one; groups nest two deep as the query allows; table cells escape
  backslashes and control characters; a status option's group follows its
  name ("Done" finishes); a row whose body fails is reported, not retried
  into a second row.
- **Not checked on a deployed environment yet:** "what is overdue in Tasks"
  and "add a task due Friday" from Claude on stage. Parity rows 22–27 say
  built, with the stage check pending.

## Departures from the design

- **KD-1: no CHECK on `kp_db_properties.type` or `kp_db_views.type`**, though
  §1 has one: keeper-databases-plus risk KA-A, and the roadmap, ask for none,
  since D1 cannot alter a CHECK and that epic adds types. pages-worker
  accepts or refuses a type.
- **KD-3: the query names its index** (`INDEXED BY
  kp_pages_database_rows_idx`): without statistics SQLite took the
  organization-wide `(org_id, trashed_at)` index and walked every page of the
  workspace.
- **KD-3: more operators than §1.2 lists** where they cost nothing:
  `is_not_empty`, text `does_not_contain`, number `≠` written `!=` too.
- **KD-2: a row's values are written right after its page, not in the
  page's insert batch**: the page insert carries its own parent check, and a
  failure between the two leaves a row with no values, which is a valid row.
- **KD-2: property and view ids are stored as UUIDs** and shown as `prop_…`
  and `view_…`, like every other id; option ids live in the config as
  `opt_…`.
- **KD-5: the table scrolls inside its own box** (the window's height less
  the page header) rather than with the page, so the virtual window knows
  its viewport.
- **KD-5: "New database" sits in a sidebar page's ⋯ menu**, beside the
  existing + that makes a page, rather than turning the + into a menu.
- **KD-6: the + offered Table only**; KD-7 adds Board and List, KD-8 the
  calendar.
- **KD-6: the builder edits one level** (conditions joined by and or or);
  a nested group saved over the API keeps working and shows as one pill.
- **KD-7: a board reads up to 1,000 rows** (ten pages) so its columns and
  counts are whole; past that the counts are of the rows read.
- **KD-7: dragging is the browser's own drag and drop**, so it is mouse
  only; on a touch screen a card opens its row, where the value can change.
- **KD-8: a month asks for rows that start in its days**: a row that began
  in an earlier month and runs into this one shows only in the month it
  starts in.
- **KD-9: a row not in a view already read is found by its title** (the
  query has no filter by id), up to 100 rows of the same title.
- **KD-9: the peek has no comments**; the row's own page has them.
- **KD-10: the block's config lives in `@saas/blocks`**, not
  `packages/contracts/src/blocks/`: since KB-1 that package is the one
  declaration both editors are built and checked from.
- **KD-11: My tasks sits under Recent pages**, Home's name for Recently
  visited since KP-10.
- **KD-1: migration 360**, the next free number in tens.

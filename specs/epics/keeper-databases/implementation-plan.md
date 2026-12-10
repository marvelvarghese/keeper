# keeper-databases — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KD-<n>-<slug>` branch with the `Orun-Task: KD-<n>` trailer, following
`docs/keeper/STATE.md` §5. A milestone closes when its "done when" list is
true on stage and recorded in `IMPLEMENTATION-STATUS.md`; the parity rows are
ticked in `keeper-core/parity-check.md` only after they were done on a
deployed environment.

## KD1 — the database resource

The tables, the routes and the query, with no screen. The migration and the
repository come first, then the routes, then the query builder on its own
(it is the part with the performance budget and the parameter limit), then
the edge and the SDK. `tests/pages-worker` runs everything on `node:sqlite`
with every migration applied, so the 5,000-row test runs there before stage.

**Done when**
- the migration creates `kp_databases`, `kp_db_properties`, `kp_row_values`, `kp_row_people`, `kp_db_views` and the rows index, and is applied on stage and prod
- `POST /pages` with `kind: "database"` makes a database with a Status property and a Table view; `GET /pages?parent=` never lists rows
- every one of the 15 types accepts a valid value, refuses a wrong one with `property_type_mismatch`, and writes the typed columns in §1.1
- a filter of 20 conditions with an "is any of" of 200 options runs as one statement under 100 parameters
- in `tests/pages-worker`, a two-condition filter and a sort over 5,000 rows return the right first page, checked against a brute-force filter
- on stage the same query answers through the edge in under 300 ms, measured from `x-edge-timings` or the client

Tasks:
- KD-1: the migration, the repository in `packages/db/src/databases`, and the wire types
- KD-2: database, property, view, row and value routes in pages-worker, and rows out of the tree
- KD-3: the query route: filters and sorts to one indexed SQL statement, with the 5,000-row test
- KD-4: the routes through the edge and `client.databases` in the SDK

## KD2 — the table view

The first screen. The database branch of the page screen, the view bar and
the table, with a cell editor per type and the property editor. Then views
as first-class: tabs, filter, sort, visible properties, each saved on its
view.

**Done when**
- "Database" from the slash menu or the sidebar makes a database page that opens on its table
- every property type can be added, renamed, given options, hidden and deleted, and every cell edits in place and survives reload
- two views of one database keep different filters, sorts and visible columns
- a database of 5,000 rows (seeded through the API) opens its table view in under a second on stage, measured in the browser's performance panel
- the app works at 375px: the table scrolls sideways, the view bar wraps to a menu

Tasks:
- KD-5: the database page and the table view with cell and property editors
- KD-6: the view bar: tabs, filter, sort and visible properties saved per view

## KD3 — board, list, calendar and the row page

The other three views and the row as a page. The board needs drag between
and within columns; the calendar needs a month grid that only asks for the
visible month (a `within` filter on the date property).

**Done when**
- a board grouped by Status shows a column per option with counts; dragging a card to another column changes its status for everyone after reload
- a list shows one line per row with visible properties
- a calendar by Due shows rows on their dates, moves a row by drag, and only queries the visible month
- clicking a row opens the side peek with properties and body; expand opens it full page; `?peek=` survives reload
- a row's body has history and comments when keeper-collab has landed, with no code in this epic

Tasks:
- KD-7: board and list views
- KD-8: calendar view
- KD-9: the row page: side peek, full page, properties above the body

## KD4 — inline databases, My tasks and agents

The block in both schemas, Home's My tasks, and the five MCP tools. The
close-out ticks rows 22-27 in `parity-check.md` after doing each on prod
(sign-in on prod depends on keeper-release KR1; until then rows are verified
on stage and the prod tick waits, noted in the status file).

**Done when**
- "Database – inline" puts a database in a page; it shows its view, survives reload, and `GET …/blocks` lists a `database` block with its ids
- the block is in pages-worker's server schema: an MCP `append_blocks` next to it leaves it intact
- Home's My tasks lists open rows assigned to the member from two databases, and drops one when its status moves to Complete
- from Claude, "what is overdue in Tasks?" answers from `query_database`, and "add a task due Friday" creates the row the member then sees
- a read connection cannot call `create_row`, `update_row` or `add_property`; the tool manifest test pins the five tools
- rows 22-27 in `keeper-core/parity-check.md` carry a date

Tasks:
- KD-10: the inline database block in the browser and server schemas
- KD-11: My tasks on Home
- KD-12: the five database tools in the MCP worker, and the parity close-out

## Sequencing note

KD1 needs only keeper-core KP1. KD-12 needs keeper-mcp (KM): the MCP worker,
its tool registry and manifest test, and `packages/blocks` for Markdown
bodies. The files property (KD-2 backend, KD-5 cell) needs keeper-files'
`kp_files` and upload route; if keeper-files has not landed when KD-5 does,
the files type is refused by the API and absent from the type menu, and a
follow-up task in this epic turns it on. keeper-collab is not required: rows
get comments and history when it lands. keeper-sharing replaces
`requireDatabaseAccess`'s body with its access function; nothing else in this
epic changes for it, and keeper-sharing decides that rows cannot be
restricted on their own (a row inherits its database), which is what keeps
the query from filtering 5,000 rows one access check at a time.

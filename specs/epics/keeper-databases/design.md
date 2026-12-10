# keeper-databases — design

## 0. What the as-built code fixes before this epic starts

- `kp_pages` already has `kind` (`page | database | row`, CHECK-constrained)
  and `database_id`. Nothing else in `200_pages_core` knows about databases.
- `kp_pages` cannot gain a column. The migration runner splits on `;` and
  runs without a transaction; `ALTER TABLE … ADD COLUMN` is not re-runnable,
  so a second run fails. Everything a database needs beyond `kind` and
  `database_id` goes in new tables. (keeper-core's design put nothing on
  `kp_pages` for KP4 either; this is a constraint, not a departure.)
- `POST /pages` refuses any `kind` but `page` (`handleCreatePage` in
  `apps/pages-worker/src/handlers/pages.ts`). This epic opens `database`
  there and adds a rows route for `row`.
- Rows are children of their database page (`parent_id = database_id`), so
  the unique `(org_id, COALESCE(parent_id,''), position)` index orders them
  and trashing a database takes its rows with it through the existing
  subtree trash. But `GET /pages?parent=` would list them in the sidebar:
  it must skip `kind = 'row'`.
- The server editor is `ServerBlockNoteEditor.create()` with the default
  schema (`apps/pages-worker/src/doc/editor.ts`), and the browser schema is
  `BlockNoteSchema.create().extend(…)` in
  `apps/web-console-next/src/components/editor/page-editor.tsx`. A block one
  side knows and the other does not is dropped (see editor.ts). The inline
  database block goes into both.
- D1 binds at most 100 parameters per statement. Lists of ids go through
  `selectWhereIn` (`@saas/db/d1`), and long value lists ("is any of") go in as
  one JSON array parameter read with `json_each`, the way
  `blockInsertStatements` in `packages/db/src/pages/repository.ts` already
  writes the projection.
- Ids are UUID `TEXT` shown as `<prefix>_<32hex>`, timestamps ISO `TEXT`,
  as everywhere in the baseline. keeper-core's `prop_…` and `view_…` prefixes
  are kept.

## 1. The resource

One migration, the next free number at landing time (210 or above, in tens),
named `NNN_pages_databases`. Every statement `IF NOT EXISTS`.

```
kp_databases                    one row per page of kind database
  page_id        TEXT PK      the database page (pg_…)
  org_id         TEXT         every query scopes by it
  inline         INTEGER      1 when the database is shown inside its parent page
  created_at     TEXT
  updated_at     TEXT

kp_db_properties
  id             TEXT PK      prop_<32hex>
  org_id         TEXT
  database_id    TEXT         pg_… of the database
  name           TEXT         unique per database, case-insensitive (unique index on lower(name))
  type           TEXT         CHECK in the 15 types below
  config         TEXT         JSON: options, groups, number format, date format
  position       TEXT         fractional index, the column order
  created_at, updated_at TEXT
  INDEX (database_id, position)

kp_row_values
  org_id         TEXT
  database_id    TEXT         repeated from the row so the indexes below need no join
  page_id        TEXT         the row (pg_…)
  property_id    TEXT
  value          TEXT         JSON, the value as the API returns it
  sort_text      TEXT         typed copy for text-like filters and sorts, COLLATE NOCASE
  sort_num       REAL         typed copy for numbers, dates, checkboxes, option rank
  PRIMARY KEY (page_id, property_id)
  INDEX (database_id, property_id, sort_num)
  INDEX (database_id, property_id, sort_text)

kp_row_people                   who a person property names, for My tasks
  org_id, user_id, page_id, property_id, database_id
  PRIMARY KEY (page_id, property_id, user_id)
  INDEX (org_id, user_id)

kp_db_views
  id             TEXT PK      view_<32hex>
  org_id, database_id TEXT
  name           TEXT
  type           TEXT         table | board | list | calendar
  config         TEXT         JSON, see §1.3
  position       TEXT
  created_at, updated_at TEXT

kp_pages                       unchanged; one new index:
  INDEX kp_pages_database_rows_idx (database_id, trashed_at, position)
```

### 1.1 The fifteen property types and their typed columns

The row's title is not a property value: it is `kp_pages.title`, shown as the
first column ("Name") and sorted and filtered on `kp_pages.title`.

| Type | `value` JSON | `sort_text` | `sort_num` |
|---|---|---|---|
| text | `"…"` | first 200 chars | — |
| number | `12.5` | — | the number |
| select | `"opt_…"` | option name | option rank |
| multi_select | `["opt_…", …]` | first option's name | count |
| status | `"opt_…"` | option name | group rank × 1000 + option rank |
| date | `{ start, end?, time? }` | ISO start | start, epoch ms |
| person | `["usr_…", …]` | first person's id | count (and rows in `kp_row_people`) |
| checkbox | `true` | — | 0 or 1 |
| url, email, phone | `"…"` | the string | — |
| files | `["file_…", …]` | first file name | count |
| created_time | — (from `kp_pages.created_at`) | — | — |
| created_by | — (from `kp_pages.created_by`) | — | — |
| last_edited_time | — (from `kp_pages.updated_at`) | — | — |

Select and status options live in the property's `config`
(`{ options: [{ id: "opt_…", name, color }], groups: [...] }` for status, with
the fixed groups "To-do", "In progress", "Complete"). Renaming an option
rewrites `sort_text` for that property's rows in one statement; deleting one
clears it from values in the same batch. A `files` value names `kp_files`
rows; the property type is accepted only once `keeper-files` has landed.

Rejected: one EAV value per type in separate tables (`kp_values_text`,
`kp_values_num`, …). It indexes the same way and doubles the joins. Rejected:
filtering `json_extract(value, …)` with expression indexes. One index per
property per database is not something a migration can create, and keeper-core
risk KP-N already ruled JSON filtering out.

### 1.2 The query

`POST /v1/organizations/{org}/databases/{id}/query` is the only way rows are
read for a view, for Home and for MCP. The body is either `{ viewId }` (the
view's saved config) or an explicit `{ filter, sorts }`, plus `cursor` and
`limit` (1–100, default 100).

```
filter := { and: [cond | group …] } | { or: [cond | group …] }   at most two levels, 20 conditions
cond   := { property: "prop_…" | "title" | "created_time" | "last_edited_time" | "created_by",
            op, value }
sorts  := [{ property, direction: "asc" | "desc" }]               at most 3
```

Operators per type: text-like `equals`, `contains`, `starts_with`,
`is_empty`; number `=, ≠, <, ≤, >, ≥, is_empty`; select and status `is`,
`is_not`, `is_any_of`, `is_empty`, and for status `group_is`; multi_select and
person `contains`, `contains_any`, `is_empty`; date `before`, `after`,
`on`, `within` (a start and an end), `is_empty`; checkbox `is`.

The builder in `apps/pages-worker/src/databases/query.ts` emits one statement:

```
SELECT r.id, r.title, r.icon, r.created_at, r.created_by, r.updated_at, r.position
FROM kp_pages r
[LEFT JOIN kp_row_values s1 ON s1.page_id = r.id AND s1.property_id = $k]   -- one per sort key
WHERE r.org_id = $1 AND r.database_id = $2 AND r.kind = 'row' AND r.trashed_at IS NULL
  AND EXISTS (SELECT 1 FROM kp_row_values v
              WHERE v.page_id = r.id AND v.property_id = $k AND v.sort_num < $k+1)    -- per condition
  AND …
ORDER BY s1.sort_num IS NULL, s1.sort_num DESC, …, r.position, r.id
LIMIT $n OFFSET $m
```

- Each condition costs two or three parameters; "is any of" and "contains
  any" pass their list as one JSON parameter (`IN (SELECT value FROM
  json_each($k))`). Twenty conditions and three sorts stay under 70
  parameters, so no query nears D1's 100.
- `multi_select contains` and `person contains` test `EXISTS (SELECT 1 FROM
  json_each(v.value) WHERE value = $k)`: a scan of one property's values in
  one database, bounded by the `(database_id, property_id, …)` index prefix.
  Accepted for 5,000 rows (see KD-C).
- The cursor is an opaque, signed offset. A row inserted while someone pages
  can shift a row across a page boundary; Notion behaves the same.
- The values of the returned rows are read in a second statement:
  `SELECT … FROM kp_row_values WHERE page_id IN (…)` through `selectWhereIn`
  (100 ids span two statements).
- The response carries `total` only when asked (`count: true`), from a
  `SELECT count(*)` with the same `WHERE`; the table view asks once.
- Board grouping does not need a special query: the board asks one query per
  column with an extra `is` condition on the group property, 50 rows each,
  plus one for "No status".

Rejected: running the filter in the Worker over all rows. 5,000 rows of
values is several megabytes per view open. Rejected: keyset pagination. With
up to three sort keys over nullable typed columns the cursor predicate grows
past what is worth testing; offset over an indexed `ORDER BY` meets the
budget at this size.

### 1.3 A view's config

```
{ filter?, sorts?, visible: ["prop_…"], widths?: { "prop_…": 180 },
  groupBy?: "prop_…",          // board: a select or status property
  hideEmptyGroups?: boolean,
  dateProperty?: "prop_…",     // calendar
  wrap?: boolean }
```

A database starts with one table view called "Table" and two properties:
the title and a "Status" status property, which is what a person who wants a
task list needs first.

## 2. The API

All in `apps/pages-worker`, forwarded unchanged by `apps/api-edge`'s pages
facade, `{ data, meta }` envelope, 404 for both "absent" and "not allowed".
Authorization is the workspace role (`page.read` to read, `page.update` to
write) until keeper-sharing replaces it with the page's effective access on
the database page; every route below calls one helper,
`requireDatabaseAccess(ctx, databaseId, "read" | "write")`, so that swap is
one function.

```
POST   /v1/organizations/{org}/pages                       { kind: "database", parentId?, title?, inline? } → page + default view
GET    /v1/organizations/{org}/databases/{id}               the database: page, properties, views
GET    /v1/organizations/{org}/databases/{id}/properties
POST   /v1/organizations/{org}/databases/{id}/properties     { name, type, config?, afterId? }
PATCH  /v1/organizations/{org}/databases/{id}/properties/{prop}   { name?, config?, position? }   type is immutable in KD
DELETE /v1/organizations/{org}/databases/{id}/properties/{prop}   deletes its values in the same batch
GET    /v1/organizations/{org}/databases/{id}/views
POST   /v1/organizations/{org}/databases/{id}/views          { name, type, config? }
PATCH  /v1/organizations/{org}/databases/{id}/views/{view}   { name?, config?, position? }
DELETE /v1/organizations/{org}/databases/{id}/views/{view}   the last view cannot be deleted
POST   /v1/organizations/{org}/databases/{id}/query          §1.2
POST   /v1/organizations/{org}/databases/{id}/rows           { title?, values?, afterId? } → the row page + values
PATCH  /v1/organizations/{org}/pages/{rowId}/values          { [propertyId]: value | null }
GET    /v1/organizations/{org}/my-tasks                      rows naming the caller in a person property, not complete
```

- A row is created by `POST …/rows`, not `POST /pages`: it seeds the row's
  document with `seedDoc` like any page, writes its values in the same batch
  as the page, and appends `database.row.created`.
- `PATCH …/values` validates each value against its property type and
  options, then writes `value`, `sort_text`, `sort_num` (and `kp_row_people`)
  with `INSERT … ON CONFLICT DO UPDATE` in one batch with the row's
  `updated_at`/`updated_by`. `null` deletes the value.
- Errors: the baseline's codes plus `property_type_mismatch` (422 with the
  field), `invalid_filter` (422 with a path into the filter),
  `database_not_found` is not a new code: it is `not_found`.
- `GET /my-tasks`: rows whose `kp_row_people` names the caller, and whose
  status (if the database has one) is not in the "Complete" group, and whose
  first checkbox (if no status) is not checked, ordered by the first date
  property, 50 at most. One statement over `kp_row_people (org_id, user_id)`.
- The edge (`apps/api-edge/src/pages-facade.ts`) adds the patterns for
  `/databases/{id}…`, `/pages/{id}/values` and `/my-tasks`; pages-worker's
  `ORG_SCOPED_RE` in `src/router.ts` gains `databases|my-tasks`. Board drags
  and cell edits are `PATCH …/values`, counted in the `pages` family
  (300/min per token, 3000 per org); the query is a `POST` in the same
  family. No new family: a person editing a table does not approach 300 a
  minute, and an import (keeper-release) writes through the repository, not
  the edge.
- The SDK gains `client.databases` in `packages/sdk/src/databases.ts`; the
  wire types live in `packages/contracts/src/databases.ts`.

## 3. The app

In the UI brief's language: flat, one line per row, chrome that appears on
hover, no helper text.

- **Making one.** The slash menu gets "Database" (full page, a child of this
  page) and "Database – inline". The sidebar's + menu on a page offers "New
  database". A database page shows its icon and title like any page, then
  the view bar, then the view.
- **View bar.** Tabs, one per view, with a + that offers Table, Board, List,
  Calendar. On the right, quiet icon buttons: Filter, Sort, Properties (and
  Group on a board), Search in this view, and a primary "New". A filter or
  sort that is on shows as a pill under the bar ("Status is Done", "Due
  ascending"); clicking a pill edits it. Changing a filter saves the view for
  everyone, as in Notion.
- **Table.** Header row of property names with type glyphs; a column menu
  (rename, type options, sort, filter, hide, delete); resize by dragging the
  header edge. Rows are 33px, one line. A cell edits in place: text and
  number inline, select and status as an option menu with "Create …",
  date as a small calendar popover, person as a member picker from
  `client.members`, checkbox on click, files through `keeper-files`' upload.
  "+ New" at the bottom. Rows are virtualised: only the visible ones mount,
  and the next 100 load as the list nears its end.
- **Board.** Columns per option of the group property, in option order, with
  the count in the header; cards show the title and up to three visible
  properties. Drag a card between columns (a `PATCH …/values` of the group
  property, optimistic) and within a column (the row's `position`, used when
  the view has no sort). "+ New" at the foot of each column creates a row with
  that value.
- **List.** One line per row: icon, title, the visible properties right-aligned
  in faint text.
- **Calendar.** A month grid by the view's date property; a row shows on its
  start date (and spans to its end); "Today" and month arrows; drag a row to
  another day changes its date. Rows without a date are reachable from a
  "No date" count.
- **Row peek.** Clicking a row opens it from the right, 50% of the content
  width, over the view: the row's title, its properties as label/value rows,
  then its body in the same BlockNote editor every page uses. An expand
  button opens `/w/[workspace]/p/[rowId]` full page, where the properties sit
  between the title and the body. The URL carries `?peek=pg_…`, so a peek
  survives reload and can be linked.
- **Inline database.** A block that renders the database's current view,
  the view bar compacted to tabs and "New", capped at 10 rows with "Load
  more". Its title is the database page's title. Deleting the block does not
  delete the database: the database stays a child page of the host page, as a
  linked database does in Notion, and is in the sidebar under it.
- **Home: My tasks.** Under Recently visited, a plain list: status dot, title,
  database name in faint text, due date right-aligned, overdue dates in the
  danger colour. Empty: the section is absent.

Code: a new `apps/web-console-next/src/components/databases/` (view bar,
`table-view.tsx`, `board-view.tsx`, `list-view.tsx`, `calendar-view.tsx`,
`row-peek.tsx`, cell editors, `use-database.ts` on TanStack Query), the
database branch in `components/pages/page-screen.tsx`, the block in
`components/editor/page-editor.tsx`, and the section in
`components/home/home-view.tsx`. Query logic (filter building, value
formatting, date grids) sits in plain `.ts` modules so the DOM-less jest
suite in `tests/web-console-next` can test it.

## 4. The inline database block

A custom BlockNote block, type `database`, `content: "none"`, props
`{ databaseId: string, viewId: string }`.

- Its config (type, prop schema, content) is one module,
  `packages/contracts/src/blocks/database-block.ts`, imported by both sides so
  they cannot drift.
- The browser wraps it with `createReactBlockSpec` and renders the inline
  database. pages-worker wraps it with `createBlockSpec` and a render that is
  never called, and `getEditor()` in `apps/pages-worker/src/doc/editor.ts`
  creates `ServerBlockNoteEditor.create({ schema })` with the same schema
  the browser uses (default blocks, `codeBlock`, `database`).
- The projection writes it as a `kp_blocks` row of type `database` with its
  props, so MCP's `get_page` and Markdown export see it. `packages/blocks`
  (keeper-mcp) renders it in Markdown as a link to the database page.
- It lands in two deploys: first the block in both schemas with the slash
  items hidden (an old tab that does not know the block would delete it on
  load, see KD-D), then the slash items.

Rejected: an inline database as an embed of a `/w/…/p/…` URL inside a
generic block. The server would not know which database a page shows, and
the projection could not tell agents.

## 5. MCP tools (in `apps/mcp-worker`, built by keeper-mcp)

| Tool | Input | Does |
|---|---|---|
| `get_database` | `databaseId` | the schema: properties with types and options, views, row count, as Markdown with ids |
| `query_database` | `databaseId`, `filter?`, `sorts?`, `viewId?`, `cursor?` | rows as a Markdown table with row ids, through the query route |
| `create_row` | `databaseId`, `title`, `values?`, `body?` (Markdown), `idempotencyKey` | a row, and its body through `appendBlocksUpdate` → `mergeUpdate` |
| `update_row` | `rowId`, `values`, `idempotencyKey` | `PATCH …/values` |
| `add_property` | `databaseId`, `name`, `type`, `options?`, `idempotencyKey` | a property |

Values go in by name ("Status": "Done", "Due": "2026-12-12") as well as by
id; the tool resolves names against the schema and refuses an unknown option
rather than creating one (an agent typo would otherwise add options). Dates
accept ISO dates only; "Friday" is the client model's job. Read connections
get the first two only. Results carry the row URL. The tool manifest test
pins the five names and schemas.

## 6. Events, secrets, Cloudflare resources

Events through `appendEventWithAudit`: `database.created`,
`database.property.created`, `database.property.deleted`,
`database.row.created`. Not per value change (a table edit is many a
minute); the row's `page.updated` covers it. No secret, no new Cloudflare
resource, no new rate family.

## 7. Parity rows covered (`keeper-core/parity-check.md`)

22 create a database with typed properties · 23 table, board, list, calendar
· 24 filter, sort, group, several views · 25 a row opens as a page with its
own body · 26 a database inline in a page · 27 an agent queries a database and
adds or changes rows.

## 8. Out of scope

- Relations, rollups, formulas (parity row 38) and timeline, gallery, forms,
  charts (row 39). keeper-core's parity map named a later `keeper-databases`
  epic for them; that slug is now this epic, so those rows move to
  `keeper-databases-plus` (KA).
- Changing a property's type after creation (delete and re-add in KD).
- Linked databases (one database shown in several pages with different
  views), database templates, row-level sharing beyond what keeper-sharing
  gives every page, CSV import (keeper-release) and export.
- Sub-items, dependencies, "unique id" properties.

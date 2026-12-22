# keeper-databases (KD) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KD1 — the database resource | KD-1 merged; KD-2 (routes) and KD-3 (the query) in review | #119 |
| KD2 — the table view | | |
| KD3 — board, list, calendar and the row page | | |
| KD4 — inline databases, My tasks and agents | | |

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
- **KD-1: migration 360**, the next free number in tens.

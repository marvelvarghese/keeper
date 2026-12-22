# keeper-databases (KD) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KD1 — the database resource | KD-1 in review (migration 360, the repository, the wire types) | |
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

## Departures from the design

- **KD-1: no CHECK on `kp_db_properties.type` or `kp_db_views.type`**, though
  §1 has one: keeper-databases-plus risk KA-A, and the roadmap, ask for none,
  since D1 cannot alter a CHECK and that epic adds types. pages-worker
  accepts or refuses a type.
- **KD-1: migration 360**, the next free number in tens.

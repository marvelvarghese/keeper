# formula

Keeper's formula language for database properties (keeper-databases-plus
design §1.5): `parse(source)`, `check(ast, schema)` and `evaluate(typed, row)`,
plus `tokenize` for the editor's colouring and `CATALOG` for its function list.

A workspace package with no dependencies. pages-worker computes stored
formula values with it; the app uses the same build for the live preview,
unsaved rows and volatile formulas, so both sides agree by construction.

## Depends on

- (none)

## Depended on by

- pages-worker (KA-3), web-console-next (KA-4)

# keeper-apps (KQ) — Implementation status

As-built ≠ intent. This file records what actually shipped.

## KQ-1 as built

- `PropertyConfig` of a number has two new optional keys: `currency` (an ISO
  4217 code; absent is US dollars, as before) and `unit` (up to 12 characters,
  shown after a plain number). Both are in the property's JSON: no migration.
- The column's menu offers nine currencies and a field for the unit. A number
  first shown as money takes the currency of the region in the browser's
  language. Rupees are grouped the Indian way.
- A cell takes what it shows: `₹1,23,456.50`, `4.6 km`.
- **Not done:** charts write plain numbers, and both phone apps show every
  currency as US dollars and no unit.

## KQ-2 as built

- `packages/contracts/src/pieces.ts`: the thirteen kinds, `parsePiece`,
  `checkPiece`, `pieceProps`. `BLOCKS_SCHEMA_VERSION` is 10.
- The block is in both editors and in `native/keeper-doc`, whose
  `SCHEMA_VERSION` is 10 too. Nothing in the app adds one yet: the deploy after
  this one does. Until then one says that its data is safe.
- Markdown writes a piece as `<!-- piece goal {…} -->` and reads it back. A
  public page leaves it out: its data is the workspace's.
- A search finds a piece by its name.
- **Left for the phone apps, before their next build:** they send a number of
  their own with each save (`schemaVersion` in `EditorModel.swift`,
  `SCHEMA_VERSION` in `EditorModel.kt`), still 9. Until it is 10 the server
  refuses what they write on a page that the website has saved.

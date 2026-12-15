# keeper-blocks (KB) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KB1 — one schema, columns and equations | KB-1 in review (one schema, parity test, schema-version guard) | KB-1: PR pending |
| KB2 — synced blocks and embeds | | |
| KB3 — buttons and reminders | | |

## KB-1 — as built

- `packages/blocks/src/schema.ts` declares every type (`KEEPER_BLOCK_TYPES`,
  `KEEPER_INLINE_TYPES`, `KEEPER_STYLE_TYPES`), the custom configs (callout,
  bookmark, pageLink — KF's), `CODE_BLOCK_DEFAULT_LANGUAGE`,
  `BLOCKS_SCHEMA_VERSION = 1` with its bump rule, and
  `schemaShape` / `keeperSchemaMismatches` / `assertKeeperSchema`. KB-8/KB-9
  (Mermaid, the flowchart builder) added no type: a diagram is a `codeBlock`
  in `mermaid`. No KG block types exist.
- `tests/pages-worker/src/blocks-schema.test.ts` loads the real server editor
  and the real app schema module and compares types, props, content kinds and
  the ProseMirror node/mark sets, pins the v1 shape
  (`fixtures/schema-shape-v1.json`), and round-trips every type through Yjs.
- Migration `270_pages_schema_version` adds `kp_page_docs.schema_version`.
- Spike (local `wrangler dev`, workerd): a callout, bookmark, pageLink and a
  mermaid codeBlock round-trip through `blocksToYXmlFragment` →
  `yXmlFragmentToBlocks` → `projectBlocks` with no DOM. pages-worker bundle
  (`wrangler deploy --dry-run`): 8143.18 KiB / 1737.24 KiB gzip before,
  8149.86 KiB / 1739.20 KiB gzip after.

## Verified on stage

- **KB-1 (2026-12-15).** A new page's `GET …/doc` answered `schemaVersion: 1`.
  Real Yjs saves: version 1 → 200 (stored 1); version 2 → 200 (stored 2);
  version 1 again → **409 `schema_too_new`** (stored stays 2); version 2 →
  200. `schemaVersion: 0` → 422. An empty update (`AAA=`) writes nothing and
  so does not raise the stored version. In the app, an edit to a meeting
  page saved and survived a reload.

## Departures from the design

- **KB-1: the app sends its version in the save body, not a header.**
  `MergePageDocRequest.schemaVersion` instead of `x-keeper-schema`, so
  api-edge (CORS allow-list, pages facade) is unchanged.
- **KB-1: the version is a `kp_page_docs` column, not a Yjs map** (`keeper.schema`
  in the document). The server is the only one who checks it, a column is
  read in the query that loads the document, and an app never has to write
  it into the document.
- **KB-1: a save without a version is taken as version 1 and checked**, not
  skipped: an app from before KB-1 is exactly the old app the guard is for.
  The only caller of `POST …/doc` is the app; agents and meetings-worker write
  through the block routes, which are not checked.
- **KB-1: the app's schema module stays `schema.tsx` with its renders**
  rather than a DOM-free `schema.ts` with lazy renders: it already evaluates
  in Node without a DOM, which the parity test proves by importing it.
- **KB-1: the server's codeBlock default language is now `javascript`**
  (the app's), not BlockNote's `text`. The Markdown converter sets `text`
  explicitly, so agent writes are unchanged.

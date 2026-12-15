# blocks — architecture

Keeper has one editor schema (KB-1). Both editors are built from this package
alone, and both are checked against it.

- `@saas/blocks/schema` is plain data and pure functions (no BlockNote, no
  React, no DOM): the custom configs (`callout`, `bookmark`, `pageLink`) in
  `KEEPER_CUSTOM_BLOCK_CONFIGS` / `KEEPER_CUSTOM_INLINE_CONFIGS`, the complete
  type lists `KEEPER_BLOCK_TYPES`, `KEEPER_INLINE_TYPES`, `KEEPER_STYLE_TYPES`,
  `CODE_BLOCK_DEFAULT_LANGUAGE`, `BLOCKS_SCHEMA_VERSION`, and
  `schemaShape` / `keeperSchemaMismatches` / `assertKeeperSchema`.
- `@saas/blocks/server` builds `keeperServerSchema` (stub renders) for
  pages-worker's `ServerBlockNoteEditor`, and asserts it at module load.
- `apps/web-console-next/src/components/editor/schema.tsx` builds the
  browser schema with React renders from the same configs and asserts it at
  module load (`assertKeeperSchema(…, "browser")`).
- `@saas/blocks/markdown` is Keeper's own Markdown converter (KM-5), used by
  mcp-worker and meetings-worker; it imports no BlockNote.
- `@saas/blocks/seed` (KN-1) is `seedUpdateForPage(pageId)`: a new page's
  first document (one empty paragraph in the `PAGE_DOC_FRAGMENT` fragment),
  built with a headless `BlockNoteEditor` from `keeperServerSchema`, written
  by Yjs client `0` with the block id `seed-<first 12 hex of the page id>`.
  It needs no DOM and no React, so pages-worker (workerd) and the app (the
  browser, KN-2/KN-3) import the same module and make the same bytes;
  `seedDoc` uses it for every new page.

## The seed bytes are a contract

A browser that seeded a page offline with an older build and a server that
seeds it today must produce identical bytes: the two seeds are then one Yjs
insert and the page has one root. If they differ they collide on the same Yjs
ids (client 0, clocks 0…) with different content. `tests/blocks/src/seed.test.ts`
pins the bytes for one page id and checks that the workerd and browser
bundles produce them. Anything that changes them — a prop added to
`paragraph` or to every block, a BlockNote upgrade that converts differently —
is a breaking change to plan (a new seed client id, and a rule for which seed
a page uses), never a re-pin.

Mermaid diagrams (KB-8, KB-9) are `codeBlock`s in the language `mermaid`, not a
type of their own, so they are not in the lists.

## The schema version

`BLOCKS_SCHEMA_VERSION` (an integer, 1 today) stands for the set and shape of
the schema. **Bump rule:** any change to the set or shape — a block, inline or
style type added, removed or renamed; a prop added, removed, renamed, or its
default or allowed values changed; a block's content kind changed — bumps it by
one in the same pull request. Changing only a render does not.

A page's document records the highest version that wrote it
(`kp_page_docs.schema_version`, migration 270). pages-worker refuses a
document save from an app with a lower version (409 `schema_too_new`), and the
app opens such a page read-only, because y-prosemirror deletes nodes its
schema does not know and the deletion would be saved.

`tests/pages-worker/src/blocks-schema.test.ts` (the parity test) loads the
real server editor and the real app schema module and fails if their block,
inline or style types, props or ProseMirror node/mark types differ; it also
compares the shape with `tests/pages-worker/src/fixtures/schema-shape-v<N>.json`
for the current version, so a shape change without a bump fails.

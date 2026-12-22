# keeper-blocks (KB) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KB1 — one schema, columns and equations | KB-1 merged; KB-2 first deploy #138; KB-3 (equations) first deploy in review | KB-1; #138; KB-3: PR pending |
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

## KB-2 — as built

- `columnList` and `column` are `@blocknote/xl-multi-column` 0.57.1's blocks
  (licence `GPL-3.0 OR PROPRIETARY`, used under GPL-3.0 beside Keeper's
  AGPL-3.0, design §2.1). The app registers that package's specs (renders,
  side-by-side drop, resizing) and its `multiColumnDropCursor`; the server
  registers the same configs from `packages/blocks/src/schema.ts`
  (`COLUMN_BLOCK_CONFIG`, `COLUMN_LIST_BLOCK_CONFIG`) with stub frames,
  because the package imports React and the seed bundle (KN-1) must stay
  free of it. The parity test compares every ProseMirror node's content
  expression and group between the two, so an upgrade that changes the
  package's configs fails it.
- `tableOfContents` (no props, no content) renders the page's headings 1 to 3
  (`lib/table-of-contents.ts`, columns and toggles included, empty headings
  skipped), indented 12px per level below the top level used, and follows
  every change; a click scrolls to the heading.
- `BLOCKS_SCHEMA_VERSION` 4 (`schema-shape-v4.json`); a page holding any of
  the three needs 4 (`requiredSchemaVersion`). Projection: `columnList` and
  `column` rows with empty text, each column's blocks nested under it, column
  by column.
- Markdown (get_page, append_blocks): `[toc]`, and a layout as
  `<!-- columns -->`, `<!-- column -->` (or `<!-- column width=1.5 -->`) before
  each column's blocks, `<!-- /columns -->`. One column reads as its blocks;
  an empty column gets a paragraph; an inner open marker is dropped (columns
  never nest), so the parser never recurses on a layout.
- Shipped in two deploys: this one with "Two columns", "Three columns" and
  "Table of contents" off (`COLUMNS_AND_CONTENTS_IN_SLASH_MENU`).

## KB-3 — as built

- `equation` (block, props `{ latex }`, content `none`) and `inlineEquation`
  (inline, props `{ latex }`); `BLOCKS_SCHEMA_VERSION` 5
  (`schema-shape-v5.json`). A page holding either needs 5: the projection
  counts a block's inline equations in `props.inlineEquations`.
- Projection text: a block equation's row text is its LaTeX; `inlineText`
  returns an inline equation's LaTeX, so search finds both by source.
- KaTeX 0.16 in the app only (`lib/katex.ts`): `trust: false`,
  `throwOnError: false`, `strict: "ignore"`, `maxSize: 20`, `maxExpand: 100`,
  a fresh `macros` object per render (KaTeX's `\gdef` writes into it), and
  sources over 4,000 characters not rendered. A test feeds it `\href`,
  `\url`, `\htmlData`/`Class`/`Style`/`Id`, `\includegraphics`, raw HTML,
  a runaway macro and a huge `\rule`: the markup has no link, script, image,
  handler, `href`/`src` or foreign id; the source shows only as the escaped
  MathML annotation. The stylesheet is imported by `page-editor.tsx` (the
  editor chunk).
- **Independent review (a fresh agent given the diff) found no script,
  remote load, link or id injection, and four other problems, all fixed
  here.** (1) A 3.7 KB `\def` expanded to 16.5 MB of HTML, and another took
  46 s, in every viewer's tab: macro definitions (`\def`, `\gdef`,
  `\newcommand`, `\let`, `\global`, …) are refused, `maxExpand` is 100, and
  markup over 200,000 characters is not put in the page. (2) Negative
  `\kern`, `\mskip`, `\raisebox` and `\rule` could draw an inline equation
  over the words before it: both renders are clipped to their own box
  (`contain: paint`, the inline one `inline-block`, `overflow: hidden`, at
  most 4em tall). (3) A line break in inline LaTeX turned the paragraph into
  a heading on a Markdown round trip: inline LaTeX is one trimmed line, in
  the editor and in the Markdown writer. (4) The `$…$` shortcut could swallow
  a mention or page link: the pattern refuses U+FFFC. Left as is: an
  unclosed `$$` takes what follows into the equation, as Markdown math does.
- Editing: clicking an equation opens a popover with a monospace field and a
  live preview; Enter or Done saves, Escape or Cancel leaves it. A new empty
  equation opens for typing. Typing shortcuts (`equationInputRules`): `$$`
  and a space on an empty line make a block; closing `$…$` makes an inline
  one, unless the content starts or ends with a space or the opening `$`
  follows a word character, `\` or `$` (prices stay text).
- Markdown via `mdast-util-math`/`micromark-extension-math` (MIT): a block is
  `$$` fences, inline `$…$`. Reading, `$…$` whose content starts or ends with
  a space stays text ("$5 and $10"); a literal `$` in text is written `\$`.
- Shipped in two deploys: this one with "Equation", "Inline equation" and the
  typing shortcuts off (`EQUATIONS_IN_SLASH_MENU`).

## Verified on stage

- **KB-1 (2026-12-15).** A new page's `GET …/doc` answered `schemaVersion: 1`.
  Real Yjs saves: version 1 → 200 (stored 1); version 2 → 200 (stored 2);
  version 1 again → **409 `schema_too_new`** (stored stays 2); version 2 →
  200. `schemaVersion: 0` → 422. An empty update (`AAA=`) writes nothing and
  so does not raise the stored version. In the app, an edit to a meeting
  page saved and survived a reload.

## Departures from the design

- **KB-2: the server does not import `xl-multi-column`.** It declares the two
  configs itself (see above); the app uses the package. Design §1 had
  `withMultiColumn` on both sides.
- **KB-2: the column layout's Markdown has a closing marker**
  (`<!-- /columns -->`) and an opening one, so blocks after a layout are not
  read into its last column.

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

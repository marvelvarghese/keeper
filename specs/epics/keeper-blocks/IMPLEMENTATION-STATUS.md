# keeper-blocks (KB) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KB1 — one schema, columns and equations | built: KB-1, KB-2, KB-3 merged and deployed (KB-8, KB-9 earlier); signed-in stage checks pending | KB-1; #138 + #163; #143 + #164 |
| KB2 — synced blocks and embeds | built: KB-4, KB-5 merged and deployed; signed-in stage checks and the CSP enforcement pending | #145 + #165; #147 + #166 |
| KB3 — buttons and reminders | built: KB-6, KB-7 merged and deployed; signed-in stage checks and parity row 40 on prod pending | #148 + #167; #152 + #168 |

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

- **Second deploy:** "Two columns", "Three columns" and "Table of contents" turned on once #138 was live on stage and prod.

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

- **Second deploy:** "Equation", "Inline equation" and the $$ and $…$ shortcuts turned on once #143 was live on stage and prod.

## KB-4 — as built

- `syncedBlock` (props `{ syncedId: "syn_<32 hex>" }`, content `none`);
  `BLOCKS_SCHEMA_VERSION` 6 (`schema-shape-v6.json`); a page holding one
  needs 6.
- Migration `420_blocks_synced`: `kp_synced_blocks` (id, org, origin page,
  creator, `orphaned_at`) and `kp_synced_refs` (synced id, page, block id).
  The synced document is a `kp_page_docs` row keyed `syn:<uuid>`
  (`syncedDocKey`), its projection `kp_blocks` rows and its versions
  `kp_page_versions` rows under that key (at most one per ten minutes, the
  newest 50 kept). The key is never a page id, so no page route reaches it.
- `mergeSyncedUpdate` (doc/merge.ts) is `mergeUpdate`'s rules with the
  existence check against `kp_synced_blocks`
  (`packages/db/src/pages/synced.ts`); no mentions, search rows or links.
  Every page merge rebuilds the page's `kp_synced_refs` from its projection
  in the same batch (`syncedRefStatements`): a reference the page already
  held is kept; a new one only when its syncedBlock is new in this merge (not
  in the stored projection) and the merging actor can read that synced block
  (`syncedReferenceCheck`, passed by the doc, append, update and restore
  routes). A forged or foreign id is never recorded, and a refused one stays
  refused whoever saves the page next.
- Access (`synced-access.ts`): the caller's highest level on any LIVE page
  that shows it (or on its origin page while no page shows it yet, so its
  maker can put it there), through KS-4's access function
  (grants, restrictions, the workspace rule). A confined agent counts only
  pages in its subtree. View reads, edit merges (403 with view only, which
  the app turns into read-only); anything else is 404.
- Routes: `POST /synced-blocks` (edit on the origin page; writes the first
  document before answering, so every reader starts from one root),
  `GET /synced-blocks/{id}` (only the readable pages are named),
  `GET|POST /synced-blocks/{id}/doc`. The edge forwards them; a synced save
  is in the `pages_doc` rate family. The SDK has `createSyncedBlock`,
  `getSyncedBlock`, `getSyncedDoc`, `saveSyncedDoc` and `pullSyncedDoc`.
- Orphans: a synced block no existing page shows has `orphaned_at` set (by
  the merge that dropped its last reference, or by the daily purge for one
  whose pages were purged); the daily cron purges those orphaned for 30 days
  with their documents, projections and versions.
- MCP: the content route gives a readable synced block its content
  (`syncedContent`), else `syncedAccess: "none"`; `get_page` writes it as
  `<!-- synced syn_… -->` … `<!-- /synced -->` (or `no-access`). Reading
  that Markdown back makes a reference only: what is between belongs to the
  synced block, and `append_blocks` cannot change it.
- App: the block renders a nested BlockNote editor bound to the synced
  document, saved by the same autosave loop (`lib/doc-sync.ts`) on the
  synced routes. The page's editor does not see its keys, pastes or drops.
  "Synced · N pages" and a menu (Copy and sync, Unsync, Go to original) show
  on hover or focus. Copy and sync puts the Markdown marker on the
  clipboard; pasting it into a page inserts the block. Unsync replaces the
  reference with the content as ordinary blocks.
- **Independent review of the access rule** (a fresh agent, given the diff):
  it found two breaks and a leak, all fixed with tests. (1) Critical: the
  synced document was keyed by the bare UUID, and a client may choose a page
  id (KN-1). A member making a page with a synced block's id read, overwrote
  and could purge that document through the page routes. Now the key is
  `syn:<uuid>`, and the page save's seq check also requires the same
  organization. (2) High: a forged reference, refused when added, was
  recorded when someone who could read the block next saved the page. That
  gave every reader of the page read, and every editor edit. Now a new
  reference counts only when its block is new in that merge. (3) Low: the
  origin page lent access forever, even after the block left it. Now it
  lends only until a page shows the block. The review found the other paths
  sound: merge callers without the check fail closed, the room and
  meetings-worker write as the real actor, read-only agents get 404 on
  POST, confined agents are filtered, 404 is used for both missing and
  forbidden, and every statement is scoped to the organization.
- Shipped in two deploys: this one with "Synced block" and the paste off
  (`SYNCED_BLOCKS_IN_SLASH_MENU`).

- **Second deploy:** "Synced block" and pasting a copied one turned on once #145 was live on stage and prod.

## KB-5 — as built

- `embed` (props `url`, `provider`, `embedUrl`, `height` (0 = the
  provider's), `title`; content `none`); `BLOCKS_SCHEMA_VERSION` 7
  (`schema-shape-v7.json`); a page holding one needs 7. Its row's text is
  its title and link, so search finds it.
- The allow-list is `packages/blocks/src/embeds.ts`: YouTube (to
  `youtube-nocookie.com`), Vimeo, Loom, Figma, Google Maps (embed URLs
  only), GitHub Gist (`.pibb`), Spotify, Excalidraw and Miro. Each
  rule checks the host exactly, refuses credentials and ports, checks every
  captured id against a narrow character class, and builds the frame's URL
  from those parts alone (a link's own query never reaches the frame).
- The app frames only `frameUrlFor(block)`: the URL the allow-list derives
  from the block's `url`, on render, never the stored `embedUrl`. The frame:
  `sandbox="allow-scripts allow-same-origin allow-popups
  allow-presentation allow-forms"`, `allow="fullscreen;
  picture-in-picture; encrypted-media"`,
  `referrerpolicy="strict-origin-when-cross-origin"`, `loading="lazy"`, a
  faint placeholder with the provider's name until it loads, and the
  provider's height (or the block's, within 120–1200 px) at full width. A
  link off the list shows as a link.
- `GET /embeds/resolve?url=` (pages-worker, through the edge, rate family
  `pages`, any member): 422 `not_embeddable` off the list. Otherwise the
  table's answer, plus the title and an aspect-ratio height from the
  provider's fixed oEmbed endpoint (YouTube, Vimeo, Loom, Spotify, Figma):
  redirects not followed, 3 s timeout, 64 KB cap, only `title`, `width` and
  `height` read, the provider's `html` never returned. SDK `resolveEmbed`.
- Markdown: `<!-- embed -->` then the link on its own line; reading, the
  frame URL comes from the table, and a link off the list is a bookmark.
- CSP (`apps/web-console-next/csp.mjs`, from `next.config.mjs` on every
  route). Enforced: `frame-src 'self'` plus exactly the allow-list's origins
  (a test keeps the two lists equal), `object-src 'none'`, `base-uri
  'self'` and `frame-ancestors 'none'`. Report-only: the whole of design
  2.5 (`default-src 'self'`, scripts and styles `'self' 'unsafe-inline'`,
  `connect-src` the edge on workers.dev over https and wss, images `'self'
  data: blob: https:`, and so on).
- **Independent review (a fresh agent, given the diff, for XSS, framing and
  SSRF).** It could not get a frame off the allow-list: it tried `\@`,
  trailing dots, IDN, encoded ids, redirectors and Figma's `url=`. It found
  one medium and some low problems, fixed here. (1) Medium: the URL parser
  drops line breaks silently, so an embed or bookmark `url` holding `>\n\n#
  …` still parsed and wrote forged blocks into the Markdown agents read.
  Fixed: links with whitespace, `<`, `>`, `"` or control characters are
  refused, and both are written as the parser's own `href`. (2) Low:
  CodePen runs its author's scripts with forms allowed, so a fake sign-in
  form could appear inside a page. Fixed: CodePen is off the list. (3) Low:
  the resolve route now sends the canonical link and strips bidi
  characters from titles. Left: the report-only CSP's `connect-src` names
  all of workers.dev and `script-src` keeps 'unsafe-inline'; both are to be
  tightened (edge host, nonce) before that policy is enforced.
- Shipped in two deploys: this one with "Embed" in the slash menu and on a
  pasted link off (`EMBEDS_IN_SLASH_MENU`).

- **Second deploy:** "Embed" in the slash menu and on a pasted link turned on once #147 was live on stage and prod.

## KB-6 — as built

- `button` (props `label` (default "Button"), `actions`: JSON text, content
  `none`); `BLOCKS_SCHEMA_VERSION` 8 (`schema-shape-v8.json`); a page
  holding one needs 8. Its row's text is its label.
- `packages/contracts/src/actions.ts` exports the `Action` union of design
  2.6 (`insert_blocks`, `add_row`, `set_values`, `open_url`) for
  keeper-automation, plus `parseActions`, the one validator: at most 8 KB,
  10 actions and 50 inserted blocks (5 deep). Property ids and the title
  only, as plain property values. `open_url` takes https with no
  credentials. A button cannot insert a button or a synced block. It also
  exports `resolveActionValues`, which fills `@today` (a date), `@now` (a
  date-time) and `@me` (the clicker, in a person list) at the click.
- The app parses a button's actions before every click and runs them as the
  clicker, through the routes they already use: `insert_blocks` as an edit
  next to the button, `add_row` via `createRow` (optionally opening the
  row), `set_values` via `updateValues` on a row's own page only, and
  `open_url` in a new tab with `noopener`. A viewer's `add_row` is refused
  by the rows route (test). "Edit button" (on hover) opens a dialog: the
  label, then each action. `insert_blocks` is Markdown. `add_row` picks a
  database and sets each property (dates `@today`/`@now`, people `@me`,
  checkboxes, options, text and numbers). `set_values` uses the row's
  database. `open_url` takes a link.
- pages-worker refuses (422) a button whose actions do not parse in an
  append or block update (agents); a button the app writes is checked
  again at every click.
- Markdown: `[button: label]`; read back as a button with that label and no
  actions (an agent cannot click or program one).
- Shipped in two deploys: this one with "Button" off (`BUTTONS_IN_SLASH_MENU`).

- **Second deploy:** "Button" turned on once #148 was live on stage and prod.

## KB-7 — as built

- `dateMention` (inline; props `date` (`YYYY-MM-DD` or an ISO date-time),
  `endDate`, `includeTime`, `reminder`: "" or JSON `{ id: "rem_…", offset,
  userId, dueAt }`, since BlockNote props are scalars).
  `BLOCKS_SCHEMA_VERSION` 9 (`schema-shape-v9.json`); a page holding one
  needs 9. `inlineText` gives its ISO date, so search finds "2026-12-24", and
  Markdown writes the date. The rules are in `packages/blocks/src/reminders.ts`.
- `dueAt` is worked out by the app in the person's own time zone (the date,
  09:00 local without a time, minus the offset). A reminder without one is
  taken as the date at 09:00 UTC.
- Migration `430_blocks_reminders`: `kp_reminders` (scheduled, sent,
  cancelled, failed; attempts). Every page merge, in its batch
  (`reminderStatements`): the page's open reminders no longer in the
  document are cancelled, and the merging actor's own are upserted
  (re-dated means scheduled again). A reminder naming anyone else is never
  written, so nobody sets one for another person. An agent's actor is its
  `agc_` id, so agents set none.
- `WorkspaceScheduler` (`apps/pages-worker/src/scheduler.ts`) is
  pages-worker's first Durable Object class, one per workspace
  (`idFromName(orgId)`), bound as `SCHEDULER` with migration tag
  `kb7-workspace-scheduler` in every wrangler env. Its storage holds only
  the workspace id (an object cannot read the name it was addressed by).
  `POST /schedule` (sent after a merge that may have changed the actor's
  reminders) sets the alarm for the earliest scheduled reminder. `alarm()`
  calls `sendDueReminders`: for each due reminder (25 per alarm), the page
  must be live and its person able to view it, else it is cancelled. Then
  an inbox item (kind `reminder`, its id derived from the reminder's) and a
  `page.reminder` email (idempotency key the reminder's) are written, and it
  is marked sent. A failed email stays scheduled for the next alarm, and is
  `failed` after five tries. Then the next alarm is set.
- notifications-worker: template `page.reminder` ("Reminder: <page>", the
  words around the date, a link to the block). The inbox panel shows
  "Reminder: <page>". `GET /reminders?mine=1` (through the edge; people
  only, never an agent) lists the caller's scheduled reminders; SDK
  `listMyReminders`.
- App: the mention reads "Today", "Tomorrow", a weekday within the week, or
  "Dec 24", with the time if set and a bell when a reminder is set. A click
  opens the picker: date, a time toggle and time, and "Remind me" with the
  six offsets, which only the reminder's setter can change.
  `lib/date-mention.ts` reads "today", "tomorrow", weekdays, "next friday",
  ISO dates and M/D.
- Shipped in two deploys: this one with the dates in the `@` menu and "Date
  or reminder" off (`DATE_MENTIONS_IN_MENUS`).
- **The HTML export (KR-6) and public pages (KS-9/KS-10) learn every KB
  block** (`packages/blocks/src/html.ts`, in this PR because it came after
  KR-6 landed). Columns are side by side. A table of contents lists the
  document's headings. Equations are their LaTeX source, as text (no KaTeX
  outside the app). An embed is a link, only when its URL is on the
  allow-list. A date mention is its date, never its reminder. A synced
  block shows its content only when the caller supplied it (access already
  checked), so a public page shows none. A button shows nothing.

- **Second deploy:** dates in the @ menu and "Date or reminder" turned on once #152 was live on stage and prod.

## Pending: signed-in checks on stage (and prod)

Each needs a signed-in browser session; none has been done yet.

- **KB-2:** "Two columns" and "Table of contents" from the slash menu
  survive a reload; drag a block between columns; MCP `get_page` shows the
  column markers and `[toc]`.
- **KB-3:** `$$` and a space makes a block equation, closing `$x$` an
  inline one; both render with KaTeX and survive a reload; cmd-K finds an
  equation by its LaTeX; `get_page` shows `$$…$$` and `$…$`.
- **KB-4:** one edit to a synced block shows on three pages; Unsync turns
  it into ordinary blocks; Copy and sync and paste make another reference;
  a member who can open only one of those pages reads it there and nothing
  else.
- **KB-5:** YouTube, Vimeo, Loom and Figma links embed in sandboxed frames;
  a link off the allow-list stays a bookmark; no CSP violations in the
  console on login, home and a page, then enforce the full policy
  (`csp.mjs`, with `connect-src` naming the edge host and a script nonce).
- **KB-6:** a button inserts a checklist below itself; another adds a row
  with `@today` and `@me` filled in; a viewer's click is refused.
- **KB-7:** a reminder two minutes out lands in the inbox and as a
  `page.reminder` email within a minute of being due; deleting the mention
  cancels it; parity row 40 checked on prod and ticked in
  `parity-check.md`.

## Verified on stage

- **KB-1 (2026-12-15).** A new page's `GET …/doc` answered `schemaVersion: 1`.
  Real Yjs saves: version 1 → 200 (stored 1); version 2 → 200 (stored 2);
  version 1 again → **409 `schema_too_new`** (stored stays 2); version 2 →
  200. `schemaVersion: 0` → 422. An empty update (`AAA=`) writes nothing and
  so does not raise the stored version. In the app, an edit to a meeting
  page saved and survived a reload.

## Departures from the design

- **KB-7: the reminder carries `dueAt`**, worked out by the app in the
  person's own time zone; the server cannot know it. Without `dueAt`, a
  date with no time is taken as 09:00 UTC.
- **KB-7: the scheduler stores its workspace's id** in Durable Object
  storage (the reminders themselves stay in D1).
- **KB-7: the `reminder.sent` event is not emitted yet**: the inbox item
  and the email are the record.

- **KB-5: only the frame directives are enforced.** Design 2.5 enforces the
  whole CSP after one report-only deploy, checked in the browser console on
  stage. That check needs a signed-in session, so the full policy stays
  report-only until it is done (pending). `frame-src`, `object-src`,
  `base-uri` and `frame-ancestors` cannot affect anything the app loads
  today (it has no frames or objects), so they are enforced now.
- **KB-5: CodePen is not on the allow-list** (design 2.5 had it): see the
  review above.
- **KB-5: an embed in Markdown is marked** (`<!-- embed -->` before the link):
  a bare link on its own line was already a bookmark.

- **KB-4: no live room for a synced document.** It saves over HTTP like a
  page without a room (design 2.4 allows this until keeper-collab's room
  serves it); another tab sees an edit within the pull interval.
- **KB-4: a synced block's content is not in the host page's search row.**
  The page's projection holds the `syncedBlock` row only.
- **KB-4: `kp_synced_blocks.orphaned_at` instead of `trashed_at`**, and no
  `org_id` on the refs' primary key (ids are UUIDs, refs are written only for
  ids of the same workspace).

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

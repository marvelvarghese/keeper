# keeper-blocks — design

## 0. Why the schema comes first

Today the app builds its editor from
`BlockNoteSchema.create().extend({ blockSpecs: { codeBlock: createCodeBlockSpec(codeBlockOptions) } })`
in `apps/web-console-next/src/components/editor/page-editor.tsx`, and
pages-worker builds its server editor with `ServerBlockNoteEditor.create()` and
no schema in `apps/pages-worker/src/doc/editor.ts`. They agree only because
`codeBlock` is a default block type too. The comment in `editor.ts` states the
hazard: a conversion that meets a node its schema does not know deletes it from
the Yjs document it reads. `merge.ts` protects the stored document by reading
copies, so on the server an unknown block is "only" missing from `kp_blocks`,
which means missing from search, backlinks, export and every MCP read. In the
browser there is no copy: y-prosemirror deletes the unknown node from the live
document, and the next save sends the deletion to the server.

So every custom block in this epic has two obligations, and both are a
done-when line on its task:

1. it is declared in `packages/blocks`, so `apps/pages-worker/src/doc/editor.ts`
   registers it in the server editor's schema and `projectBlocks` gives it a row;
2. it is in the app's schema, built from the same declaration.

If keeper-files (KF) or keeper-collab (KC) has already added a custom block
(a callout, a file block, a mention) with its own schema plumbing, KB-1 moves
those declarations into the package rather than building a second path.

## 1. The schema module: `packages/blocks`

The workspace package keeper-files KF-4 creates (`@saas/blocks`, component
`blocks`), so Keeper has one schema path, not two. Its BlockNote configs
depend on `@blocknote/core` only; keeper-mcp KM-5 adds the Markdown
converter as the `@saas/blocks/markdown` entry, which imports no BlockNote and
no DOM. KB-1 extends the package with what follows. It exports:

```ts
export const KEEPER_SCHEMA_VERSION: number;          // bumps whenever a block or inline type is added
export const blockConfigs: Record<string, BlockConfig>;    // type name → { propSchema, content: "inline" | "none" | "table" }
export const inlineConfigs: Record<string, InlineContentConfig>;
export function serverBlockSpecs(): BlockSpecs;      // createBlockSpec(config, { render: () => ({ dom: placeholder }) }) per block
export function serverInlineSpecs(): InlineContentSpecs;
export function schemaTypeNames(): { blocks: string[]; inline: string[] };
```

`apps/pages-worker/src/doc/editor.ts` changes from
`ServerBlockNoteEditor.create()` to
`ServerBlockNoteEditor.create({ schema: BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, ...serverBlockSpecs() }, inlineContentSpecs: { ...defaultInlineContentSpecs, ...serverInlineSpecs() } }) })`,
with multi-column applied by `withMultiColumn` from the `xl-multi-column`
package (§2.1). The render functions on the server are never called by the two
conversions the worker uses; they exist because a block spec requires one.
The app builds React specs with `createReactBlockSpec(blockConfigs.x, { render })`
from the same configs.

**The parity test** (`tests/pages-worker/src/blocks-schema.test.ts`): builds the
server editor, and builds the app schema from a module of the app that has no
DOM dependency (`apps/web-console-next/src/components/editor/schema.ts`,
extracted from `page-editor.tsx` in KB-1, with React renders imported lazily),
and asserts the two sets of block and inline type names are equal. It also
round-trips one instance of every type through `blocksToYXmlFragment` and
`yXmlFragmentToBlocks` on the server and asserts nothing was dropped.

**The version guard.** A page document gains a Yjs map `keeper` with key
`schema` (the `KEEPER_SCHEMA_VERSION` of the newest writer). The app sets it to
its own version when it is higher, on first edit. On load, if the document's
version is higher than the app's, the editor opens read-only with one line in
the top bar, "This page uses a newer version of Keeper. Reload to edit.", and a
Reload button. The document save also refuses (`409 schema_too_new`) any
update from a client whose `x-keeper-schema` request header is lower than the
stored document's version, and `doc-sync.ts` treats that answer like
`page_in_trash`: read-only, with the reload line. That closes the gap for a
tab that loaded before another tab bumped the version. The header is added to
`ALLOWED_HEADERS` in `apps/api-edge/src/cors.ts` and to `FORWARDED_HEADERS` in
`pages-facade.ts`; a request without it (an agent, a script) is not checked,
because the server's own conversions read copies. keeper-offline (KN) relies on this guard: a
cached app can be weeks old.

Rejected: keeping two hand-written schemas in step by review (it already
nearly went wrong once: the code-block comment in `page-editor.tsx`), and
running the browser's schema on the server by importing the app's React blocks
into the Worker (React renders pull a DOM and the 1.7 MB editor bundle grows,
risk KP-A).

## 2. The blocks

Each subsection names the BlockNote type, its props, how it projects into
`kp_blocks` (`type`, `props`, `text`), and how it renders. "Registered" means in
`packages/blocks`, therefore in both editors.

### 2.1 Columns: `columnList` and `column`

From `@blocknote/xl-multi-column` (licence `GPL-3.0 OR PROPRIETARY` at 0.57.1,
checked on npm). `withMultiColumn(schema)` on both sides, its drop-cursor
extension and its slash items ("Two columns", "Three columns") in the app, and
side-by-side drag. A `column` has `width` (a ratio). Projection: `columnList`
and `column` become rows with no text; their children nest under them with
`parentId` and `depth`, so reading order is column by column. Markdown export
(KR) writes the columns one after the other.

**The `xl-` packages, decided one by one** (all are `GPL-3.0 OR PROPRIETARY`):

| Package | Use | Why |
|---|---|---|
| `xl-multi-column` | yes, under GPL-3.0 | GPL-3.0 code may be combined with AGPL-3.0 code (each licence's §13 allows it); the combined work is distributed under AGPL-3.0 with the GPL part keeping its terms. Holds only while KP-E stays AGPL-3.0 (risk KB-A). |
| `xl-ai` | no | built-in AI is not planned (parity row 44); agents use MCP |
| `xl-pdf-exporter`, `xl-docx-exporter`, `xl-odt-exporter` | not in this epic | export is keeper-release's; if it wants PDF or Word, the same GPL reasoning applies and it decides |
| `xl-email-exporter` | no | no email-from-page feature |

### 2.2 Table of contents: `tableOfContents`

No props, no content. The app renders the page's headings (from
`editor.document`, levels 1 to 3, indented 12px per level) as links that scroll
to the heading; it updates on every change. Projection: one row with empty
text (the headings are already rows). Slash item "Table of contents".

### 2.3 Equations: `equation` and inline `inlineEquation`

`equation` props `{ latex: string }`, content `none`; `inlineEquation` an inline
content type with props `{ latex }`. Rendered with KaTeX (MIT) in the app,
`throwOnError: false`, `trust: false`, `maxSize: 20`, `maxExpand: 500`, and
`strict: "ignore"`, so a hostile string cannot run `\href` or `\htmlData`
tricks or loop. Editing: click opens a popover with a monospace field and the
live render; `$$` at a line start makes a block, `$…$` typed inline makes an
inline equation. Projection: the block's `text` is its LaTeX source so search
finds it; `apps/pages-worker/src/doc/project.ts` `inlineText` learns
`inlineEquation` (returns its `latex`). The KaTeX stylesheet and fonts are
loaded with the editor chunk only. Published pages (KS) render server-side with
`katex.renderToString`, which needs no DOM.

### 2.4 Synced blocks: `syncedBlock`

Props `{ syncedId: "syn_…" }`, content `none`. The content lives in its own Yjs
document. A synced block is one row of:

```
kp_synced_blocks
  id              text        UUID, shown as syn_<32hex>; also the key of its document in kp_page_docs and kp_blocks
  org_id          text
  origin_page_id  text        pg_… the page it was created on
  created_by      text
  created_at      text
  trashed_at      text        set when its last reference is gone for 30 days, then purged

kp_synced_refs                one page that shows it
  synced_id       text
  page_id         text
  block_id        text        the syncedBlock's id in that page
  org_id          text
  PRIMARY KEY (synced_id, page_id, block_id)
  INDEX (org_id, page_id)
```

`kp_page_docs` has no foreign key to `kp_pages` (migration `200_pages_core`),
so the synced document is a `kp_page_docs` row keyed by the synced id, and its
projection is `kp_blocks` rows under the same key. `mergeUpdate` gains a
`target: { kind: "page" | "synced" }` option: the synced path checks
`kp_synced_blocks` instead of `kp_pages` for existence and the trash, and
writes versions to `kp_page_versions` under the synced id as well.
`kp_synced_refs` is derived from the referencing pages' documents on merge
(the projection already sees every `syncedBlock` row), so it can never
disagree with them.

**Access.** Reading a synced document is allowed when the caller can read any
live page in `kp_synced_refs` for it; editing, when they can edit any such
page. Inserting a reference to an existing synced block (paste of a copied
synced block) is checked at merge: a new `syncedBlock` whose `syncedId` the
actor cannot read is removed from the projection's `kp_synced_refs` and the
block renders "No access to this synced block". Agents see a synced block in
`get_page` as its content inside a marked region with the `syn_` id.

**Editing.** The app renders a nested BlockNote editor bound to the synced
document (loaded and saved through the same `doc-sync` loop, or the room when
keeper-collab's room serves it), with an accent outline on hover and a label
"Synced · 3 pages". Its menu: "Copy and sync", "Unsync" (copies the content
into the page as ordinary blocks and drops the reference), "Go to original".

Rejected: rendering a read-only copy of a block from the origin page (Notion
lets every copy edit; and it would leak the origin page's neighbouring blocks
to code that loads it); a new `kp_pages.kind` (the `CHECK (kind IN …)` in
`200_pages_core` cannot be extended without rebuilding the table).

### 2.5 Embeds: `embed`

Props `{ url, provider, embedUrl, height, title }`, content `none`. Paste a URL
on an empty line → the menu "Embed / Bookmark / Link" (bookmark is KF's block)
offers Embed only for an allow-listed host.

**The allow-list** (`packages/blocks/src/embeds.ts`, one table of
`{ provider, match: RegExp over the URL, toEmbedUrl(url) }`):
YouTube (`youtube.com/watch`, `youtu.be` → `www.youtube-nocookie.com/embed/<id>`),
Vimeo, Loom, Figma (`figma.com/file|design|proto` → `www.figma.com/embed?embed_host=keeper&url=…`),
Google Maps (`google.com/maps/embed`), CodePen, GitHub Gist (via
`gist.github.com/<user>/<id>.pibb`), Spotify, Excalidraw, Miro. The regexes are
fixed code, not user input.

**Rendering.** `<iframe src={embedUrl} sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms" referrerpolicy="strict-origin-when-cross-origin" loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media">`.
`allow-same-origin` is safe here because the frame's origin is the provider's,
never Keeper's. The app re-derives `embedUrl` from `url` through the table at
render time and refuses to frame a stored `embedUrl` that does not match (a
document is editable by agents and other members, so stored props are input).

**Resolve route** (optional enrichment): `GET /v1/organizations/{org}/embeds/resolve?url=`
in pages-worker answers `{ provider, embedUrl, title, height }`; for providers
with oEmbed (YouTube, Vimeo, Loom, Spotify, Figma) it fetches the provider's
fixed oEmbed endpoint for the title and aspect ratio only, never its `html`.
The worker fetches only those fixed endpoints (no user-supplied host), with a
3-second timeout and a 64 KB cap. Rate family `pages`.

**CSP.** The app gains a Content-Security-Policy from `next.config.mjs`
`headers()`: `default-src 'self'`; `connect-src 'self'` plus the edge origin;
`frame-src` exactly the allow-list's embed hosts; `img-src 'self' data: blob:`
plus the files origin (KF) and `https:` for bookmarks' images; `style-src 'self' 'unsafe-inline'`
(Mantine injects styles); `script-src 'self' 'unsafe-inline'` (the App Router's
inline bootstrap; a nonce is a later hardening); `object-src 'none'`;
`base-uri 'self'`; `frame-ancestors 'none'`. Shipped as
`Content-Security-Policy-Report-Only` for one deploy, checked in the browser
console on stage, then enforced in the same task.

### 2.6 Buttons: `button`

Props `{ label, actions: Action[] }` (JSON in a string prop, ≤ 8 KB), content
`none`. Actions, a union in `packages/contracts/src/actions.ts` that
keeper-automation (KU) reuses for automation actions:

```ts
type Action =
  | { type: "insert_blocks"; blocks: PageBlockInput[]; where: "below" | "above" }
  | { type: "add_row"; databaseId: string; values: Record<string, unknown>; open: boolean }
  | { type: "set_values"; values: Record<string, unknown> }       // only on a database row's page
  | { type: "open_url"; url: string };                             // https only
```

`insert_blocks` runs in the browser as an ordinary edit (it is just typing
faster). `add_row` and `set_values` call KD's existing routes as the person
clicking, so their permissions apply, and values may use the tokens
`@today`, `@now` and `@me`. The editor shows a button as a quiet secondary
button with its label; "Edit button" opens a dialog listing actions. An agent
cannot click a button; `get_page` shows it as `[button: <label>]`.

### 2.7 Date mentions and reminders: inline `dateMention`

Inline content with props `{ date: ISO date or date-time, endDate?, includeTime, reminder?: { id: "rem_…", offset: "at" | "5m" | "1h" | "1d" | "2d" | "1w", userId: "usr_…" } }`.
Typed `@today`, `@tomorrow`, `@next friday`, or a date, or from the `@` menu
(which KC introduces for people and pages). Renders as faint-accent text,
"Friday 3:00 PM", relative when within a week; a bell icon when a reminder is
set. `inlineText` returns the formatted date so search finds "2026-12-24".

**Reminders are derived from the document.** `projectBlocks` collects every
`dateMention` with a `reminder` into the merge result, and the merge batch
upserts them into:

```
kp_reminders
  id          text        rem_… from the mention's props
  org_id      text
  page_id     text        pg_… (or syn_… inside a synced block)
  block_id    text
  user_id     text        usr_… who set it and is reminded
  due_at      text        ISO, the mention's date minus the offset, in UTC
  status      text        scheduled | sent | cancelled
  sent_at     text
  INDEX (org_id, status, due_at)
```

…and cancels the page's scheduled reminders that are no longer in the
document. The document stays the one source: delete the mention and the
reminder is gone. A reminder whose `userId` is not the merging actor is
ignored (nobody can set reminders for someone else).

**The scheduler.** pages-worker gains its first Durable Object class,
`WorkspaceScheduler` (`src/scheduler.ts`), one per workspace by
`idFromName(orgId)`, with SQLite storage off (state is D1). After a merge
changes `kp_reminders`, the worker calls the org's scheduler with the next
`due_at`; the object sets an alarm for the earliest one. On alarm it reads due
`scheduled` rows from D1, and for each: checks the page is live and the user
can still read it, writes an inbox entry through keeper-collab's inbox table
and route code ("Reminder: <text around the mention> · <page title>"), sends an
email through `@saas/notifications-client` with a new template
`page.reminder`, marks it `sent`, and sets the next alarm. A failed send
retries at the next alarm, up to five times. keeper-automation (KU) adds its
run queue to the same object.

Wrangler: `durable_objects.bindings` `{ name: "SCHEDULER", class_name: "WorkspaceScheduler" }`
and `migrations: [{ tag: "v1", new_sqlite_classes: ["WorkspaceScheduler"] }]`,
repeated in every env block (wrangler envs do not inherit bindings). The
`workers-deploy` token already deploys a Durable Object (api-edge's
`RateLimiterDO`). pages-worker also binds `NOTIFICATIONS_WORKER`, is added to
`NOTIFICATIONS_INTERNAL_ACTOR_VALUES` in `packages/contracts/src/notifications.ts`
(if KC has not already), and declares the `dependsOn` edge.

Rejected: a cron trigger (the account is near its cron limit, baseline-map §8,
and a minute's granularity is coarse for "at 3:00"); Cloudflare Queues (no
Queues resource or token scope exists, the same gap R2 had).

## 3. The API

Routes in pages-worker behind the pages facade (`ROUTES` in
`apps/api-edge/src/pages-facade.ts` gains the patterns), `{ data, meta }`.

```
POST   /v1/organizations/{org}/synced-blocks            { originPageId, blocks?: PageBlockInput[] } → { syncedBlock: { id, originPageId } }
GET    /v1/organizations/{org}/synced-blocks/{id}/doc   → { state, seq }          read: any referencing page readable
POST   /v1/organizations/{org}/synced-blocks/{id}/doc   { update, stateVector? } → { seq, update }   rate family pages_doc
GET    /v1/organizations/{org}/synced-blocks/{id}       → { syncedBlock, pages: [{ id, title, icon }] }  readable ones only
GET    /v1/organizations/{org}/embeds/resolve?url=      → { provider, embedUrl, title, height } | 422 not_embeddable
GET    /v1/organizations/{org}/reminders?mine=1         → { reminders: [...] }   the caller's scheduled reminders
```

`pagesRouteFamily` in the facade puts `POST …/synced-blocks/{id}/doc` in the
`pages_doc` family, as it does for page documents. New error codes in
`PAGE_ERROR_CODES`: `schema_too_new` (409), `not_embeddable` (422).

## 4. The app

- The slash menu (`getItems` in `page-editor.tsx`) gains, under the existing
  groups: "Two columns", "Three columns", "Table of contents", "Equation",
  "Synced block", "Embed", "Button", and under a new group "Inline":
  "Inline equation", "Date or reminder". Each with a lucide icon, no subtext
  beyond BlockNote's default.
- Popovers (equation, embed URL, button actions, reminder picker) are the UI
  brief's floating surfaces: 28px rows, keyboard reachable, Escape closes.
- A synced block's outline and label appear only on hover or focus.
- Embeds show a faint placeholder with the provider name until the frame
  loads; at 375px they are full width with the stored aspect ratio.
- The reminder picker: date, time toggle, "Remind me" with the offsets.

## 5. MCP

`get_page` already returns Markdown of the projection with block ids (KM).
KB extends `packages/blocks` (KM's Markdown converter) for each new type:
columns as consecutive sections with a `<!-- column -->` marker, equations as
`$$…$$` and `$…$`, a table of contents as `[toc]`, a synced block's content
between `<!-- synced syn_… -->` markers, an embed as its URL on its own line,
a button as `[button: label]`, a date mention as its ISO date. `append_blocks`
accepts the same forms; an agent can create a synced block reference only to a
synced block it can read.

## 6. Events, secrets and resources

Events: `synced_block.created`, `reminder.sent` (with the user and page).
New template `page.reminder` in `apps/notifications-worker/src/templates/index.ts`.
New resource: the `WorkspaceScheduler` Durable Object namespace in
pages-worker. No secrets.

## 7. Parity rows

From `parity-check.md`: **40** (synced blocks, columns, equations, embeds,
table of contents, buttons). Date mentions and reminders are not a row of
their own; they complete row 21's mentions (KC owns 21).

## 8. Out of scope

- Embeds of arbitrary sites or by pasted `<iframe>` HTML; PDFs embedded inline
  (keeper-files' file block covers PDFs).
- Button actions that send email or call webhooks (keeper-automation's
  automations do that, with run logs).
- Recurring reminders, reminders for other people, reminders on database date
  properties (KU automations: "when date is today, notify").
- Whiteboard, mermaid diagrams, audio recording blocks, AI blocks.
- Re-ordering columns by keyboard beyond what `xl-multi-column` offers.

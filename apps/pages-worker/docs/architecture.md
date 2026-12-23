# pages-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/pages-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `membership-worker`, `policy-worker` — in-process RPC
  to sibling Workers; no public hops between contexts. Every route asks
  membership-worker for the caller's role facts and policy-worker for a
  decision on a `page.*` action.
- **D1** → `PLATFORM_DB`, the platform database.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.
- **Durable Object** → `IMPORT_JOBS`, class `ImportJob` of this Worker
  (SQLite-backed, migration tag `kr4-import-job`): one per import (KR-4).

## The document

A page's content is a Yjs document holding a BlockNote document in the XML
fragment named `PAGE_DOC_FRAGMENT` (`"document"`, exported from
`@saas/contracts/pages` — the browser editor must bind to the same name).

- `kp_page_docs.state_b64` is the source of truth: the whole document as one
  base64 Yjs state update. It is TEXT because the SQL executor cannot bind a
  BLOB. The encoded state may not exceed 1 MB (`doc_too_large`), which in
  practice is roughly 4,500 ordinary blocks.
- `kp_blocks` is a projection of it — one row per block, flattened depth-first
  with `parent_id`, `position` and `depth`, and the block's plain text. It is
  replaced in the same atomic batch that writes the document.
- `kp_page_docs.schema_version` (KB-1, migration 270) is the highest editor
  schema version (`BLOCKS_SCHEMA_VERSION` of `@saas/blocks`) that wrote the
  document; it only rises. `GET …/doc` returns it as `schemaVersion`.
  `POST …/doc` takes the app's `schemaVersion` in the body (absent = 1) and
  answers 409 `schema_too_new` (details `schemaVersion`,
  `clientSchemaVersion`), merging nothing, when it is lower than the
  document's — even for an empty pull. Writes built here (block append,
  replace, delete, seed) are not checked: the server's conversions read
  copies; they stamp pages-worker's own version.
- The server reads a document with BlockNote's server editor, built from
  `@saas/blocks/server` (the same declarations as the app's editor, KB-1),
  which knows a fixed set of block types. A node of a type it does not know (written by a
  newer editor in a browser) has no row in the projection, but it stays in the
  stored document: see "Reading never writes" below.

## The one merge function

`src/doc/merge.ts` exports `mergeUpdate`, and every content write goes through
it. It has no HTTP in it.

1. Load the stored document (an empty one if the page has none) and apply the
   incoming Yjs update.
2. Encode the new state and project it to block rows.
3. In one `executeBatch`: write the document with `seq + 1`, bump the page's
   `updated_at` / `updated_by`, write a version row when the actor is not a
   person (reason `agent`) or the page's newest version is older than ten
   minutes or absent (reason `autosave`), drop the page's versions beyond its
   newest 100 (`PAGE_VERSION_RETENTION`), and replace the page's block rows.
4. Return the new `seq` and the Yjs diff the caller lacks, computed from the
   state vector it sent.

An update that changes nothing writes nothing and returns the current `seq`.

**Concurrency.** D1 has no interactive transaction, only an atomic batch whose
statements are fixed up front. The write is optimistic on `seq`: the batch's
first statement sets `seq` to NULL unless the stored `seq` is still the one the
merge read (and unless the page is still live), and `kp_page_docs.seq` is
`NOT NULL`, so a lost race is a constraint failure that aborts the whole batch.
The loser re-reads and merges again on top of the winner — up to five times,
then 409 `conflict`. Retrying is safe because applying a Yjs update twice is a
no-op, and for the same reason a client that gets 409 simply sends again.

**Batch size.** Block rows travel as one JSON parameter per statement, read
back with `json_each` (D1 allows 100 bound parameters per statement), 500 rows
or 400,000 characters per statement. Up to 24 such statements ride in the one
batch with the document, the `seq` check and the version. There is no second
batch: a projection that would need more is refused with `doc_too_large` and
nothing is written, so the projection is never behind its document and there
is nothing to repair. A document within the 1 MB limit fits.

**Reading never writes.** The editor's two conversions go through
y-prosemirror, which deletes from the Yjs document it is given any node its
schema cannot build. So the stored document is never handed to them. The
projection is read from a throwaway copy of the encoded state. A block type
the server does not know is therefore missing from `kp_blocks` and intact in
`kp_page_docs`.

**Seeding.** A new page's document is seeded with one empty paragraph (through
`mergeUpdate`, without a version). A BlockNote document has one root node, and
whoever first writes to an empty fragment creates it: two writers starting
from nothing would each create their own root, and the merged document would
have two. Seeding gives every reader the same root to write into.

The seed is deterministic (KN-1): `seedUpdateForPage(pageId)` from
`@saas/blocks/seed` writes the paragraph as Yjs client `0` with the block id
`seed-<first 12 hex of the page id>`, so a page's seed is the same bytes here
and in a browser that created the page offline, and two seeds of one page
merge as one root. `seedDoc` (on create) and `ensureSeeded` (a page still at
`seq` 0) both use it, loaded lazily after the editor. Pages seeded before
KN-1 keep their random seeds; nothing is migrated.

**Client-chosen ids (KN-1).** `POST /pages` takes an optional `id`, a v4 UUID
as `pg_<32 hex>` (`isClientPageId` in `@saas/contracts/pages`; anything else
is 422 on `id`). The id grants nothing: authorization, agent confinement and
the parent checks run exactly as without one, before the id is looked at. If
the id already names a page of this organization, the request is a replay
when that page is a live `page` with the same parent and title (200 with the
page; no seed, no audit event, no new position, `afterId` ignored) and a clash
otherwise (409 `conflict`, no details). An unused id is inserted; if the
insert hits the primary key (the same create racing itself, or an id taken in
another organization), the page is read again in this organization and the
same replay-or-clash rule decides, and an id held only by another
organization answers the same generic 409 — nothing about that page.

`appendBlocksUpdate` builds the update that appends BlockNote blocks to a
page's current document (for agents); it writes nothing, and its result goes
to `mergeUpdate`. An append only adds: the new blocks are converted by the
editor in a scratch document and their Yjs nodes are copied to the end of the
page's root block group. Existing content is not read through the editor and
not rewritten, so existing blocks keep their ids, unknown block types survive,
and the update merges in either order with what a person is typing.
`readBlocks` reads the projection and its `seq` in one batch.

## Request bodies

Every route that reads a body reads it through one helper that counts bytes
as they arrive and stops at the limit: 16 KB (`PAGE_JSON_BODY_MAX_BYTES`) for
create and update, the base64 of 1 MB plus 256 KB for the merge. A declared
Content-Length over the limit is refused without reading; a body with no
Content-Length is cut off when it passes the limit. Both answer 413
(`bad_request`, or `doc_too_large` on the merge).

BlockNote's server editor is imported lazily, on the first document route in
an isolate; it, ProseMirror and React are most of the bundle. Only its Yjs
conversions are used — its Markdown and HTML helpers need a DOM and are not.

## The tree

- Sibling order is a fractional index (`fractional-indexing`): a base-62 string
  compared as plain bytes, so a move rewrites one row.
- No two siblings share a position: a unique index on (organization, parent,
  position) covers trashed pages too. Create, move, reorder and
  restore-to-top are read, compute, write; when two of them compute the same
  position the index refuses the second, which reads and computes again, up to
  eight times, then 409 `conflict`. A member's favorites are ordered the same
  way under the same rule.
- A move checks for a cycle in the statement that performs it.
- Trashing stamps the page and its live descendants with `trashed_at` and
  `trashed_root` (the page that was trashed). Restore brings back the rows
  carrying that `trashed_root`, so a page trashed earlier inside the subtree
  stays in the trash. Only a trashed root can be restored; if its parent is
  still in the trash it comes back at the top level.
- Restore is one statement that checks the decision it carries out: in place
  only if the parent is still live, to the top level only if it still is not.
  A parent trashed or restored between the read and the write restores
  nothing, and the handler reads and decides again. A live page is never left
  under a trashed one.
- Deleting for good removes a trashed page's trashed subtree with its
  documents, blocks, versions, favorites and recents in one atomic batch. The
  walk follows trashed pages only, so it cannot take a live page.

## Imports (KR-4)

`POST …/imports?source=markdown|notion&parentId=` takes a zip as its raw body
(at most 100 MB, Cloudflare's request limit), streams it to R2 at
`imports/<org>/<job>.zip`, records a `kp_import_jobs` row and wakes the
`ImportJob` Durable Object named by the job id. Its alarm calls
`runImportStep` (`src/imports/runner.ts`) until the job finishes; each step
does at most 25 entries or 20 seconds and writes its progress to D1:

1. **plan** — the zip's central directory, read by one range read from the
   end of the object, becomes `kp_import_items` (`src/imports/plan.ts`).
   Unsafe names (`..`, absolute, control characters) are skipped as error
   lines; more than 10,000 entries, ZIP64, entries that overlap or claim a
   compressed size that does not fit what they inflate to, or more than 1 GB
   inflated fails the job. Markdown over 1 MB and images over 20 MB are
   skipped.
2. **create** — every page and folder page, parents first, under a root page
   (the single top folder's name, else the zip's). No seed.
3. **images** — each image read by range, inflated under the size its
   directory declared (`src/imports/zip.ts`), checked against its magic
   bytes, stored in R2 and `kp_files` on the page of its folder.
4. **fill** — each Markdown file: front matter `title:`, `markdownToBlocks`,
   parsed in pieces of about 16 KB cut at blank lines outside code fences
   (the parser's tree costs about a thousand times hostile input; a piece
   that cannot be cut is kept as text), links and images rewritten
   (`src/imports/content.ts`, at most 2,000 per page, resolved against the
   job's items in memory: relative links to
   the import's pages become page links, relative images its files; only
   http, https and mailto stay), then the blocks as the page's first update
   through `mergeUpdate` (or `appendBlocks` if the page was opened and
   seeded meanwhile).
5. **finish** — any page still without a document is seeded; the job is
   `done`, `import.finished` is appended and the zip deleted.

**A Notion export** (`source=notion`, KR-5) is the same job with Notion's
shapes: ` <32 hex>` is stripped from every name; part zips at the top of the
upload (Notion splits large exports) are copied out to
`imports/<org>/<job>-part-<n>.zip` by a streamed inflate (one level deep,
at most 20) and read like the upload; each database's CSV (`DB_all.csv`
over `DB.csv`) becomes a database page whose properties are inferred from
the column's values (`src/imports/csv.ts`: checkbox, number, date, select,
multi_select, else text; "Name" is the title), and its rows become row
pages with their values, matched by title to the row pages in the
database's folder for their content. Notion's leading title heading and a
row's `Name: value` lines are not kept as content.

Page ids, file ids and block ids are derived from the job id and the
entry's path, so a step that died after a write finds that write and does
not repeat it: a deploy or an eviction mid-import only delays the next
alarm. A broken entry is an error line (the first 100 are kept, all are
counted). Every step re-checks that the member may still add pages under
the root, and images and content check edit access on the page they write
to. A step is counted in `failures` before it runs and uncounted when it
returns, so steps that die with their isolate (memory, CPU) still fail the
job at five. Imports are a person's: agents and service principals get 404,
and a member lists and reads only the jobs they started. At most three are
queued or running in a workspace, two of them one member's, reserved in
one statement before the upload is read; a job that has not moved for an
hour holds no slot, and the daily cron (the trash purge's) fails it and
deletes its zip. Cancel deletes the zip at once.

## Export (KR-6)

`GET …/pages/{id}/export?format=markdown|html&subtree=0|1` (`src/handlers/export.ts`,
`src/export/build.ts`). One page answers as `text/markdown` (its title as
front matter, which the importer reads back) or a standalone HTML document
(`blocksToHtml` from `@saas/blocks/html`: escaped text, only http, https and
mailto links), both with `Content-Security-Policy: sandbox`. With
`subtree=1` the answer is a zip streamed as it is built (fflate, stored;
each pull adds one chunk, so memory holds about one chunk): `Title.md` and a
folder `Title/` with its children and files, a database as `Title.csv`
(cells a spreadsheet would run as a formula are prefixed with `'`) with its
rows as pages in `Title/`. Links between exported pages and to exported files
are relative, so the zip imports back as the same pages (tested for every
KP1 block type). Only pages the caller can read are exported; a page left
out takes everything under it, and a link to a page outside the export becomes the
text "Untitled", so no title from outside it is written. At most 500
pages and 200 MB of files (413 `export_too_large`). `page.exported` is
appended. MCP `export_page` asks the same route for one page as the agent.

## Templates (KR-7)

`kp_page_templates` (migration `460_pages_templates`) holds one row per page
marked as a template; a purge deletes it with the page. The routes are in
`src/handlers/templates.ts`:

- `PUT` and `DELETE …/pages/{id}/template` mark and unmark a page or a
  database (not a row). Edit access on the page (`page.update` through the
  access function); twice is once. `template.marked` and
  `template.unmarked` are appended only when something changed.
- `GET …/templates` lists the marked live pages the caller can read (the
  access function), newest first, at most 200; a confined agent sees only
  the ones inside its root.
- `POST …/templates/{id}/use { parentId?, title? }` needs read access on the
  template (which must be marked) and `page.create` on the parent, or the
  workspace level at the top; a confined agent needs both inside its root.
  It copies the template and its live sub-pages the caller can read (a page
  under one they cannot read is left out with it), at most 200 pages with
  database rows counted (else 413 `template_too_large`, nothing made),
  parents first:
  1. the pages: new ids, titles (the `title` override for the top copy),
     icons, kinds, sub-pages at their positions under their parent's copy,
     the top copy last under its parent;
  2. each database's `kp_databases` row, properties (new ids, option ids
     kept) and views, their configs moved to the copied properties (visible,
     sorts, filters, groupBy, dateProperty, widths; a reference to a
     property not copied is dropped);
  3. the files the copies show (`keeper://file/<id>` in a document, a file
     cover, a `files` value): the R2 object and the `kp_files` row are
     copied, owned by the copy of the page that owned the file, so purging
     the template never breaks a copy. A file of a page the caller cannot
     read, or of a page outside the template that is for other people than the
     copy (KR-22), is not copied and its reference stays;
  4. covers, then row values (relation, computed and derived types are not
     copied as values) and relation links whose two rows are both copies,
     with the link counts recomputed;
  5. documents: the template page's blocks (`readPageContent`, a copy of the
     stored state) are rewritten — new block ids; page, database, view and
     file ids inside the template's subtree moved to the copies' — and
     written as the copy's FIRST update (`buildAppendBlocksUpdate(null, …)`
     then `mergeUpdate` at `expectedSeq: 0`), never on a seed. A copy whose
     template page has no document is seeded at the end (`ensureSeeded`).
  Links to pages outside the template stay as they are. A relation to a
  database outside the copy becomes one-way with no links; the reverse side
  of a relation whose forward side is outside is left out. If anything
  fails after the top copy exists, the top copy goes to the trash with what
  was made under it and the answer is 503. `template.used` is appended
  with the template id, the parent and the number copied.
  A copy keeps the privacy of the page it was made from (KR-15): when the
  template is not for the whole workspace (it or a page above it is
  restricted and not shared with everyone, or its teamspace is closed or
  private), the top copy starts restricted to the person copying. It does not
  when it goes inside the same restricted page or teamspace, under pages
  shared with nobody the template is not shared with. A page inside with a restriction of its own keeps
  one too, for the person copying whomever it was shared with. Only a member holds a restricted page: for a guest or an API key
  such a page inside is left out, and a copy that would have to start
  restricted answers 403. This is asked again once the contents are read; a
  template closed, moved or trashed meanwhile is not copied (503).

The use is one request, not a job: 200 pages fit one Worker invocation
(each copy is a page insert, a merge and a few statements).

## Audit

`page.created`, `page.moved` (a change of parent — not a rename or a reorder),
`page.trashed`, `page.restored`, `page.purged`, `import.started` and
`import.finished` are appended with their audit
entries through `@saas/db/events`, category `pages`. A document merge is not
audited. The audit write is not atomic with the change it records; a new page
is seeded before its `page.created` is appended, so a failed audit write
leaves a complete page behind a 503.

## Not found

A page that does not exist and a page the caller may not see answer with the
same body: 404 `not_found`, "Not found" — the baseline's, as projects-worker
answers for a project. There is no page-specific code to tell them apart.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed through the edge's pages facade). Cross-context calls
go over service bindings; nothing else may reach into its storage.

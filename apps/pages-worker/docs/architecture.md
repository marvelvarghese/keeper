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

## The one merge function

`src/doc/merge.ts` exports `mergeUpdate`, and every content write goes through
it. It has no HTTP in it.

1. Load the stored document (an empty one if the page has none) and apply the
   incoming Yjs update.
2. Encode the new state and project it to block rows.
3. In one `executeBatch`: write the document with `seq + 1`, bump the page's
   `updated_at` / `updated_by`, write a version row when the actor is not a
   person (reason `agent`) or the page's newest version is older than ten
   minutes or absent (reason `autosave`), and replace the page's block rows.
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
or 400,000 characters per statement. Up to 24 such statements ride in the
first batch with the document, the `seq` check and the version; a larger
projection overflows into follow-up batches that are not atomic with the
document, which the next merge repairs. At the 1 MB document limit the first
batch is enough.

**Seeding.** A new page's document is seeded with one empty paragraph (through
`mergeUpdate`, without a version). A BlockNote document has one root node, and
whoever first writes to an empty fragment creates it: two writers starting
from nothing would each create their own root, and the merged document would
have two. Seeding gives every reader the same root to write into.

`appendBlocksUpdate` builds the update that appends BlockNote blocks to a
page's current document (for agents); it writes nothing, and its result goes
to `mergeUpdate`. `readBlocks` reads the projection.

BlockNote's server editor is imported lazily, on the first document route in
an isolate; it, ProseMirror and React are most of the bundle. Only its Yjs
conversions are used — its Markdown and HTML helpers need a DOM and are not.

## The tree

- Sibling order is a fractional index (`fractional-indexing`): a base-62 string
  compared as plain bytes, so a move rewrites one row.
- A move checks for a cycle in the statement that performs it.
- Trashing stamps the page and its live descendants with `trashed_at` and
  `trashed_root` (the page that was trashed). Restore brings back the rows
  carrying that `trashed_root`, so a page trashed earlier inside the subtree
  stays in the trash. Only a trashed root can be restored; if its parent is
  still in the trash it comes back at the top level.
- Deleting for good removes a trashed page's subtree with its documents,
  blocks, versions, favorites and recents in one atomic batch.

## Audit

`page.created`, `page.moved` (a change of parent — not a rename or a reorder),
`page.trashed`, `page.restored` and `page.purged` are appended with their audit
entries through `@saas/db/events`, category `pages`. A document merge is not
audited.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (to be exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.

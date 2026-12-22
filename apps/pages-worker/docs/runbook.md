# pages-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

Its tables come from migration `200_pages_core`, applied by `db-migrate` on
the same merge. Until that has run, every route that touches the database
answers 503.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth. A migration is never reverted: the tables stay.

## Verify

The deploy lane's own verify/smoke is the gate. The worker has no public URL;
the edge forwards the pages routes to it, and `GET /health` over a service binding reports whether
its three bindings are configured. Its behaviour is covered by
`tests/pages-worker`, which CI runs (profile `verify`).

To check a change locally:

```bash
pnpm --filter @saas/pages-worker wire:fixture
pnpm --filter @saas/pages-worker build       # wrangler dry-run; prints the bundle size
pnpm --filter @saas/pages-worker-tests test
```

## Common failures

- **Missing `WIRING_*` secret at deploy**: the infrastructure terraform
  upstream has not applied — check that lane first; within one
  convergence run the DAG guarantees order.
- **Service-binding target missing (Cloudflare 10143)**: the target
  Worker does not exist yet on this account — converge the fleet before
  this lane (the bootstrap's two-pass landing handles first boot).
- **503 from every data route right after the first deploy**: migration
  `200_pages_core` has not been applied yet — check the `db-migrate` lane.
- **409 `conflict` from `POST …/doc`**: more than five merges raced on one
  page. Nothing was written for that request; the caller sends the same update
  again.
- **409 `schema_too_new` from `POST …/doc`** (KB-1): the page was written
  by an app with a newer editor schema than the caller's. Nothing was merged;
  the app shows "Reload to edit". Many of them right after a deploy means the
  app and pages-worker are on different `BLOCKS_SCHEMA_VERSION`s: deploy both.
- **The worker throws "The server editor's schema is not Keeper's"** on a
  document route: `@saas/blocks/server` no longer matches
  `@saas/blocks/schema`. `tests/pages-worker` (`blocks-schema.test.ts`) fails
  on the same thing; fix the package, not the check.
- **409 `conflict` from create, move, reorder, restore or a favorite**: eight
  attempts in a row lost their sibling position (or, for restore, their
  parent) to another writer. Nothing was written; the caller sends it again.
- **409 `conflict` "This page id is already in use" from create**: the
  request carried a client-chosen `id` (KN-1) that names another page — in
  this workspace with a different parent or title, in the trash, or in
  another workspace. The same create sent again (same id, parent, title)
  answers 200 instead. The offline outbox (KN-3) drops the op and rolls back.
- **A new page with two root paragraphs**: only possible for a page seeded
  before KN-1 (random seeds) or if `seedUpdateForPage` changed its bytes;
  `tests/blocks/src/seed.test.ts` pins them and must not be re-pinned.
- **413 `doc_too_large`**: the page's encoded document would pass 1 MB
  (about 4,500 blocks), or the request body passed its cap while being read.
  The page must be split; nothing was written.
- **413 `bad_request` from create or update**: the JSON body is over 16 KB.
- **A block is in the editor but not in `GET …/blocks`**: its type is one the
  server's BlockNote schema does not know. It is stored and merged like any
  other; only the projection cannot show it. Update `@blocknote/server-util`.
- **A page keeps "only" 100 versions**: retention. Each write that stores a
  version drops that page's versions beyond its newest 100.
- **Bundle too large / slow start**: the bundle is about 1.7 MB gzipped,
  nearly all of it BlockNote, ProseMirror and React (limit 10 MB). Keep the
  BlockNote import lazy (`src/doc/editor.ts`).

## Full-text search index (KS-1)

`kp_search_fts` is an FTS5 virtual table (migration `370_pages_search`), one
row per page, keyed by `kp_search_docs.rid`. The merge, a rename and a purge
keep it in step in their own batches; links (`kp_links`) are rebuilt by the
merge and, for a page whose `kp_search_docs.links_seq` is behind its
document's `seq`, by `GET …/doc` after it answers.

- **`wrangler d1 export` may refuse the database** because of the virtual
  table ("virtual tables are not supported"). Export without it: drop it in
  a scratch copy, or export table by table (`--table kp_pages`, …). The index
  holds nothing that is not in `kp_pages` and `kp_blocks`.
- **Rebuilding the index** (after an import, or if search misses pages):
  run, in order,
  `DELETE FROM kp_search_fts;`
  `UPDATE kp_search_docs SET links_seq = 0;`
  then the two backfill statements at the end of
  `packages/db/src/migrations/370_pages_search/up.sql` (the
  `INSERT OR IGNORE INTO kp_search_docs …` and the `INSERT INTO
  kp_search_fts … WHERE NOT EXISTS …`). They are idempotent. Links come back
  as each page is next opened or saved.
- A page missing from search but present in `kp_pages`: its
  `kp_search_docs` row is absent. Saving the page (or renaming it) writes it.

## Imports (KR-4)

- **A job stays `queued`**: its Durable Object never ran. Check that the
  deploy carried the `IMPORT_JOBS` binding and the `kr4-import-job`
  migration (`wrangler deployments list`), then look for the job's errors in
  Workers Logs (`runImportStep`). A job's state is all in D1:
  `SELECT state, phase, total, done, failures, errors FROM kp_import_jobs WHERE id = '<uuid>'`.
- **A job is stuck `running`** with `failures` rising: a step keeps throwing
  (storage, or a bug). It fails itself after five in a row. To stop it at
  once, `POST …/imports/{id}/cancel` as its owner, or set `state =
  'canceled'` in D1; the next alarm deletes the zip and stops.
- **Restarting a failed job** is not supported: the owner imports again
  (pages from the first attempt stay; trash them if unwanted).
- **Leftover zips**: a finished, failed or canceled job deletes its zip at
  its next step. A zip under `imports/` with no running job can be deleted.

# pages-worker-tests — architecture

A `turbo-package` component: TypeScript built by the turbo pipeline
from `tests/pages-worker`.

## How the suite is built

- **Runner**: jest with ts-jest in ESM mode, like every other `tests/*`
  package. Yjs and BlockNote are ESM-only and load under it unchanged.
- **Database**: a real SQLite engine (`node:sqlite`, Node 22.5 or newer) with
  every migration applied through the migration runner's own statement
  splitter, presented to the worker as a D1 binding. Its `batch` is a real
  transaction run without yielding, so overlapping merges interleave between
  batches and never inside one — as on D1.
- **Sibling workers**: membership-worker is a fetcher answering role facts
  from a table of test members; policy-worker is a fetcher that evaluates the
  real `@saas/policy-engine`, so role tests exercise the shipped role lists.
- **Entry point**: the worker's real `route`, called with the public path and
  the actor headers the edge sets. `mergeUpdate` is also called directly where
  a test needs to hold two merges at the same point or set the clock.

`src/harness.ts` holds all of that, plus `Tab`: a stand-in for a browser tab
holding a Yjs document.

- **Races**: the database has an `intercept` hook that runs before each
  statement reaches the engine. A test uses it to land another request between
  a handler's read and its write (a parent trashed mid-restore, a position
  taken mid-create) or to make one statement fail. With no hook set nothing is
  awaited, so parallel requests interleave as they would without it.
- **Bodies**: `call` can send a body as a stream with no Content-Length, or
  with a declared length, to exercise the size cap both ways.
- `src/editor-unavailable.test.ts` replaces the editor module with one that
  fails to load; it imports the worker only after that.

## Boundaries

A test package, not a runtime: it holds no credentials and opens no
connections.

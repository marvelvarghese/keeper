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

The deploy lane's own verify/smoke is the gate. The worker has no public URL
and no edge route yet; `GET /health` over a service binding reports whether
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
- **413 `doc_too_large`**: the page's encoded document would pass 1 MB
  (about 4,500 blocks). The page must be split; nothing was written.
- **Bundle too large / slow start**: the bundle is about 1.7 MB gzipped,
  nearly all of it BlockNote, ProseMirror and React (limit 10 MB). Keep the
  BlockNote import lazy (`src/doc/editor.ts`).

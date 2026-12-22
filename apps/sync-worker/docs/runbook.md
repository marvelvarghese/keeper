# sync-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane. The `PageRoom`
namespace is created by the `v1` migration in `wrangler.template.jsonc`, in
every environment. No secret, no D1, KV or R2.

From KC-2, `api-edge` and `pages-worker` bind to it (`SYNC_WORKER`). This
worker must be deployed before that merge: a binding to a missing Worker fails
the deploy, and policy-worker's placeholder (`tooling/deploy/fleet-stubs.mjs`)
would carry no Durable Object.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. Never remove the `PageRoom` class or its migration
once deployed: a deleted class deletes every room's storage, and with it any
edit not yet saved.

## Verify

The worker has no public URL. `GET /health` over a service binding reports
whether its bindings are configured. Its behaviour is covered by
`tests/sync-worker`, which CI runs (profile `verify`).

```bash
pnpm --filter @saas/sync-worker wire:fixture
pnpm --filter @saas/sync-worker build       # wrangler dry-run
pnpm --filter @saas/sync-worker-tests test
```

## Logs

`wrangler tail keeper-sync-worker-<env>` shows one JSON line per event, ids
only, never page content: `room.loaded` (a room woke and loaded its
document), `room.flush_retry` (pages-worker failed; the attempt and the
delay), `room.flush_refused`, `room.dropped` (someone's edits were dropped,
and why), `room.bad_frame`, `room.load_failed`. An idle room logs nothing.

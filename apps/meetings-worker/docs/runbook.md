# meetings-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane. Its tables come from
migration `230_meetings_core`, applied by `db-migrate` on the same merge.
Until that has run, every data route answers 503.

`api-edge` binds to it (`MEETINGS_WORKER`). On the merge that adds it,
policy-worker's pre-deploy (`tooling/deploy/fleet-stubs.mjs`) places a
placeholder `keeper-meetings-worker-<env>` before the edge deploys; this
worker's own deploy replaces it.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. A migration is never reverted: the tables stay.

## Verify

The worker has no public URL. `GET /health` over a service binding reports
whether its four bindings are configured. Its behaviour is covered by
`tests/meetings-worker`, which CI runs (profile `verify`).

```bash
pnpm --filter @saas/meetings-worker wire:fixture
pnpm --filter @saas/meetings-worker build       # wrangler dry-run
pnpm --filter @saas/meetings-worker-tests test
```

On stage, through the edge: `POST /v1/organizations/{org}/meetings` with a
session token answers 201 with `meeting.pageId`, and the page shows in the
sidebar.

## Common failures

- **503 from every data route right after the first deploy**: migration
  `230_meetings_core` has not been applied yet — check the `db-migrate` lane.
- **503 `Service unavailable` on create**: pages-worker failed or could not be
  reached; nothing was written.
- **404 on a meeting that exists**: the actor cannot open its page (it was
  trashed and purged, or access changed), or the request came through an
  agent connection (not supported before KG-9).
- **409 `conflict` on create**: the new page was trashed between its creation
  and the row insert; the page was sent to the trash again. Send again.
- **Service-binding target missing (Cloudflare 10143)**: the target Worker
  does not exist yet on this account — converge the fleet first.

# pages-worker-tests — runbook

## How it runs

CI plans this component when files under `tests/pages-worker` change and runs
its `verify` profile on `dev`: install, `pnpm exec turbo run test --filter=./`
(the jest suite), then build and typecheck. It deploys nothing.

A change under `apps/pages-worker` or `packages/db/src/pages` alone does not
replan this component — touch a file here too when the suite should gate it.

## Run it locally

```bash
pnpm install --frozen-lockfile
pnpm --filter @saas/pages-worker-tests test
```

## Rollback

Revert the offending commit on `main`. This package has no deployed surface.

## Common failures

- **`No such built-in module: node:sqlite`**: Node is older than 22.5.
- **`Yjs was already imported`** in the output, or `instanceof` checks failing
  inside Yjs: two copies of `yjs` resolved. Keep this package's `yjs` range
  equal to `apps/pages-worker`'s so pnpm links one copy.
- **A type error in `apps/pages-worker/src`** fails this lane's typecheck too:
  the suite compiles the worker's sources through its path alias.

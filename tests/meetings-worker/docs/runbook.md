# meetings-worker-tests — runbook

## How it runs

CI plans this component when files under `tests/meetings-worker` change and
runs its `verify` profile on `dev`: install, the jest suite, then build and
typecheck. It deploys nothing. A change under `apps/meetings-worker` alone
does not replan it — touch a file here too when the suite should gate it.

## Run it locally

```bash
pnpm install --frozen-lockfile
pnpm --filter @saas/meetings-worker-tests test
```

## Common failures

- **`No such built-in module: node:sqlite`**: Node is older than 22.5.
- **A type error in `apps/meetings-worker/src`** fails this lane's typecheck
  too: the suite compiles the worker's sources through its path alias.

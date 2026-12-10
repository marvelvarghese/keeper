# cloudflare-r2 — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state.

## Verify

```bash
orun secrets list --org ws_P02N2KWX --env stage
orun secrets list --org ws_P02N2KWX --env prod
```

## Common failures

- **"Resource already exists" with empty platform state**: adoption
  (`adopt.tf`) imports at plan time when the bucket exists.
- **`Authentication error (10000)` on an R2 resource**: verify that
  `CLOUDFLARE_R2_TOKEN` exists on the `stage` and `prod` environment rungs
  and that the `keeper-files-<env>` bucket exists in the Cloudflare account.

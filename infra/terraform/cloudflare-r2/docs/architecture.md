# cloudflare-r2 — architecture

A `terraform` component rooted at `infra/terraform/cloudflare-r2/terraform`.

- **State** lives in the platform's HTTP state backend (run-token auth) —
  no local state, no cloud-vendor state buckets.
- **Credentials are brokered per run** from the workspace's Cloudflare
  connection via the `r2-data` template (`CLOUDFLARE_R2_TOKEN`).
- **Outputs are published as job-output secrets** on the environment
  rungs: `WIRING_CLOUDFLARE_R2` (`files_bucket_name` for deploy-time binding).
- **Self-healing adoption** (`adopt.tf`): when the platform state is
  empty but the bucket already exists at Cloudflare, plan-time import
  adopts it instead of failing with "already exists".

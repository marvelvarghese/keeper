# cloudflare-r2

Provisions or adopts the Cloudflare R2 files bucket (`keeper-files-stage`, `keeper-files-prod`) for stage and prod.

Terraform-managed infrastructure for keeper, per environment (`stage`, `prod`; `dev` is verify-only and provisions nothing).

## Depends on

- (none)

## Depended on by

- **pages-worker** — Internal Cloudflare Worker for pages, documents, and files

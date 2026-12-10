# Epic: keeper-files (KF)

**keeper-core KP1 shipped pages, the tree and the editor, but a page still
cannot hold an image, a file, a video, a bookmark, a callout or a cover, and
KP1's last exit criterion ("an image dropped on a page is stored and shown
again after reload") is unmet. This epic finishes KP1. Files go into one R2
bucket per environment and are only ever reached through the edge: uploads
stream through `api-edge` into `pages-worker`, and downloads use short-lived
URLs that `pages-worker` signs and checks itself, so an `<img>` tag works
without a bearer header and no R2 access key exists. Every new block type is
declared once, in a shared schema module, and registered in both the browser
editor and the server editor, because a block the server's schema does not
know is dropped from the projection.**

When this ships a member can drop an image into a page, attach a file, embed a
video, paste a link as a bookmark, write a callout, give a page a cover, and
link a sub-page whose link text follows the child's title. The KP1 rows of the
parity ledger (1–14) are verified on prod and keeper-core's KP1 is closed.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KF** (KF1–KF3) |
| Owner(s) | `infra/terraform/cloudflare-r2` (the bucket) · `apps/pages-worker` (files, link previews, the server schema) · `apps/api-edge` (upload and signed download routes) · `packages/blocks` (the block schema, new) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (blocks, covers) |
| Builds on | keeper-core KP1 as built (PRs #4–#10) |
| Changes | Adds a Terraform root, one bucket per environment, migration `kp_files`, five routes, a `packages/blocks` schema module, three custom editor types (callout, bookmark, page link), and closes keeper-core KP1. |
| Decisions locked | (1) Files are proxied through the edge; downloads use Keeper's own HMAC-signed URLs, never R2 presigned URLs. (2) A document stores `keeper://file/file_<32hex>`, never a fetchable URL. (3) Every custom block or inline type lives in `packages/blocks` and is registered in the app and in `pages-worker`'s server editor in the same PR. (4) Sub-page links are a `pageLink` inline node holding an id, rendered with the live title. |
| Gate | KF1 is invisible (storage). KF2 is the first user-visible change. KF3 closes KP1. |
| Shipped as | |

## Read order

1. `design.md` — storage, the file routes, the block schema, the surfaces, the parity rows
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided (KF-A is open: R2 on the Cloudflare connection)
4. `IMPLEMENTATION-STATUS.md` — what actually shipped

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KF1 — files are stored | R2 bucket per env, `kp_files`, upload, signed download, SDK | a file uploaded on stage downloads from a signed URL that stops working when it expires |
| KF2 — the missing blocks | `packages/blocks`; callout, bookmark, page link in both schemas; image, file and video blocks; covers | every KP1 block survives reload, and a callout has a projection row |
| KF3 — KP1 closed | live sub-page link text, light code theme, the seq-0 guard, drag and drop checked with real pointers, close-out | rows 1–14 verified on prod; keeper-core KP1 shipped |

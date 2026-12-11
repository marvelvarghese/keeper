# keeper-files — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KF-<n>-<slug>` branch with the `Orun-Task: KF-<n>` trailer, following
`docs/keeper/STATE.md` §5. A milestone is ✅ when its "done when" list is true
on stage and recorded in `IMPLEMENTATION-STATUS.md`; parity rows are ticked
only after they were done on prod.

## KF1 — files are stored ✅

The bucket, the table and the routes, with nothing yet on screen. KF-1 starts
by answering KF-A (does the Cloudflare connection grant `r2-data`?); its
answer decides whether KF-1 lands the R2 root or the KV fallback. KF-2 is the
worker side and is written against `FileStore`, so it does not care which.
KF-3 opens it at the edge and in the SDK.

**Done when**
- `terraform apply` of `cloudflare-r2` on main created `keeper-files-stage` and `keeper-files-prod`, and `WIRING_CLOUDFLARE_R2` is published for both (or KF-A records the fallback)
- `pages-worker` deploys with its `FILES` binding on stage and prod
- on stage, `client.pages.uploadFile` stores a file and `getFile` returns a signed URL that downloads it with no token
- the same URL fails with 404 after it expires, and with a changed byte in `sig`
- a viewer's upload and another workspace's `getFile` both answer 404

**Tasks**
- KF-1: the R2 bucket per environment as a Terraform root, with the `r2-data` token, or the recorded fallback
- KF-2: `kp_files`, the file store seam, upload and signed download, the seed guard route, in `pages-worker`
- KF-3: the file routes at the edge (upload family, public signed content route) and `client.pages` file methods

## KF2 — the missing blocks ✅

First the shared schema, because every block after it must exist in both
editors at once. Then the file blocks in the editor, the bookmark with its
link previews, and covers.

**Done when**
- `packages/blocks` exists; `pages-worker`'s server editor uses Keeper's schema, and a test proves a callout, a bookmark and a page link each get a projection row
- the slash menu offers Image, Video, File, Bookmark and Callout, and each survives reload on stage
- dropping or pasting an image uploads it and shows it again after reload, in light and dark
- pasting a URL offers Bookmark, which shows the page's title and hostname
- a page can take a preset or uploaded cover, change it and remove it, and keeps it after reload

**Tasks**
- KF-4: `packages/blocks` with callout, bookmark and page link, registered in the server editor and the app
- KF-5: image, file and video blocks upload through the edge and render from signed URLs
- KF-6: bookmarks: the link preview route and the bookmark block
- KF-7: page covers: preset and uploaded, set, change and remove

## KF3 — KP1 closed ✅

The three rough edges KP-7 left, a real-pointer check of every drag, and the
close-out that verifies the KP1 parity rows on prod and marks keeper-core KP1
shipped.

**Done when**
- a new sub-page link shows the child's title and icon, and follows a rename without an edit to the parent
- code blocks are readable in light mode with a light theme and in dark with a dark one
- a page whose document is at seq 0 is seeded once on open and can be written in; two tabs opening it at once end with one root
- tree reorder, re-parent, move to top level and block drag were done with real pointer drags on stage, and any bug found has a fix and a test
- `parity-check.md` rows 1–14 carry a prod date; keeper-core's `IMPLEMENTATION-STATUS.md` reads KP1 shipped and `STATE.md` §3 is current

**Tasks**
- KF-8: sub-page links that follow the child's title, light-mode code blocks, and the seq-0 guard in the app
- KF-9: drag and drop in the tree and the editor checked with real pointer events, with fixes
- KF-10: close-out: verify rows 1–14 on prod, tick them, mark keeper-core KP1 shipped

## Sequencing note

KF-1 must merge before KF-2: a binding to a bucket that does not exist fails
the deploy, the same trap as a service binding to a missing Worker. KF-4 can
land in parallel with KF1 (it touches no storage). KF-5 needs KF-3 and KF-4.
KF-6 and KF-7 need KF-4 and KF-3. KF-8 needs KF-4 (the `pageLink` type).
KF-9 has no code dependency and can run any time; KF-10 is last.

keeper-mcp (KM) depends on this epic for `packages/blocks` (it adds the
Markdown conversion) and for the server schema: an agent's callout must be a
real block. keeper-collab (KC) reuses `pageLink` for page mentions and adds a
person `mention` inline type through the same schema module.

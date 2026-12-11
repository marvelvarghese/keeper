# keeper-files (KF) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KF1 — files are stored | ✅ shipped 2026-12-11 (stage + prod) | #12 (KF-1), #13 (KF-2), #14 (KF-3) |
| KF2 — the missing blocks | ✅ shipped 2026-12-11 (stage + prod) | #15 (KF-4), #16 (KF-5), #17 (KF-6), #18 (KF-7) |
| KF3 — KP1 closed | ✅ shipped 2026-12-11 (stage verified; prod re-check awaits KR1 sign-in) | #19 (KF-8), #20 (KF-9), KF-10 (this PR) |

## Drag-and-drop verification (KF-9)

Verified on `https://keeper-web-console-next-stage.cookpool.workers.dev` on **2026-12-11** with real pointer input (`mouse.move` / `mouse.down` / stepped `mouse.move` / `mouse.up`), using fresh top-level pages `DnD Alpha`, `DnD Beta`, `DnD Gamma` (with child `DnD Child`):

| Case | Surface | Result | Date | Notes |
|---|---|---|---|---|
| Reorder siblings | Sidebar tree | PASS | 2026-12-11 | Dragged `DnD Alpha` onto bottom quarter ("after" zone) of `DnD Beta`; order updated to `DnD Beta`, `DnD Alpha`, `DnD Gamma` and survived reload. |
| Nest under a page | Sidebar tree | PASS | 2026-12-11 | Dragged `DnD Alpha` onto middle ("inside" zone) of `DnD Beta`; `DnD Beta` expanded (`aria-expanded="true"`) with `DnD Alpha` at `aria-level="2"`, survived reload. |
| Move out to top level | Sidebar tree | PASS | 2026-12-11 | Dragged nested `DnD Alpha` onto top quarter ("before" zone) of `DnD Beta`; `DnD Alpha` returned to `aria-level="1"` above `DnD Beta`, survived reload. |
| Drop on a collapsed page | Sidebar tree | PASS | 2026-12-11 | Collapsed `DnD Gamma` (`aria-expanded="false"`), dragged `DnD Alpha` onto its middle ("inside" zone); `DnD Gamma` expanded containing `DnD Child` and `DnD Alpha`, survived reload. |
| Drag block by handle | BlockNote editor | PASS | 2026-12-11 | Opened `DnD Beta`, created `"Block One"` and `"Block Two"`, dragged `"Block Two"` by its `.bn-side-menu` handle onto the top edge of `"Block One"`, waited for `Saved`, reloaded; order persisted as `["Block Two", "Block One"]`. |

No code bugs were found in the sidebar drop computation (`dropZoneAt` / `resolveDrop`) or BlockNote block drag.

## Departures from the design

- **R2 bucket provisioning (`KF-1`, `KF-A`)**: The `r2-data` brokered token template in Orunbase is object-scoped (cannot create buckets), so `keeper-files-stage` and `keeper-files-prod` were created once in the Cloudflare dashboard and adopted into Terraform (`infra/terraform/cloudflare-r2`) with per-env `CLOUDFLARE_R2_TOKEN` secrets.
- **Purge race hardening (`KF-2`)**: `purgePageWithFiles` marks `kp_files.deleted_at` via `UPDATE ... RETURNING *` inside the same atomic batch as page deletion to eliminate a TOCTOU race between pre-reading files and purging.

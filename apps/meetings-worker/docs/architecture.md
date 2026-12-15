# meetings-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/meetings-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `pages-worker`, `membership-worker`, `policy-worker`.
  Every route asks membership-worker for the caller's role facts and
  policy-worker for a decision on a `meeting.*` action.
- **D1** → `PLATFORM_DB`, the platform database.
- **Wired configuration** (resolved at deploy time from job-output secrets
  published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.

## The model

A meeting is a page plus one `kg_meetings` row (`page_id` unique). The page
holds what people read; the row holds the meeting's state (`idle`,
`recording`, `transcribing`, `ready`, `failed`), its template, language and
times. The transcript, audio chunks and Enhance runs have their tables from
the same migration and are written from KG-3 on.

**Access to a meeting is access to its page.** There is no second access
model: meetings-worker checks its own action, then asks pages-worker, as the
actor, about the page.

- Create: `meeting.write`, then `POST /v1/organizations/{org}/pages` on
  pages-worker with the actor's headers and the request id. pages-worker
  checks `page.create` and the parent, and seeds the document. A refusal from
  pages-worker (4xx) is passed on unchanged.
- Get: `meeting.read`, the row, then `GET …/pages/{pg}` on pages-worker as the
  actor. Anything but 200 answers 404.
- List: `meeting.read` and `page.read` on the workspace, then the rows joined
  to `kp_pages` for the title, live pages only. Page access is
  workspace-wide today, so that is exactly the set of meeting pages the actor
  can open. When per-page sharing lands (keeper-sharing) the list must filter
  through its effective-access function.

## Nothing half-made

D1 has no transaction across two Workers. The create writes the page first,
then the row, with an insert guarded on the page being live in the same
organization. If the row cannot be written, the handler trashes the page
(`DELETE …/pages/{pg}` as the actor) before answering, so a failed create
does not leave a page that looks like a meeting and is not one. The trash is
best effort: if that call fails too, an ordinary page is left, which the
member can delete.

## Reading another context's table

`@saas/db/meetings` reads `kp_pages` (title and trash state) in the same
query as the meeting: the meeting has no title of its own. It never writes
it; every page write goes through pages-worker.

## Ids

`mtg_<32 hex>`, a UUID without dashes. Parsed strictly (lower-case hex,
exactly 32); anything else is 404 without a query.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its API
surface (exposed through the edge's meetings facade). Cross-context calls go
over service bindings; nothing else may reach into its storage.

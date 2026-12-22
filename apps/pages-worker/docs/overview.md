# pages-worker

Cloudflare Worker for pages and their documents — the page tree, the Yjs document with its one merge function, the block projection, trash, favorites and recents

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable: `api-edge` reaches it over the `PAGES_WORKER` service binding and forwards the public paths (`/v1/organizations/{org}/pages…`) unchanged. `client.pages` in `@saas/sdk` is the typed client.

## What it owns

The bounded context `pages`: the tables `kp_pages`, `kp_page_docs`, `kp_blocks`, `kp_page_versions`, `kp_favorites` and `kp_recents` (migration `200_pages_core`), reached through `@saas/db/pages`. Wire types are in `@saas/contracts/pages`.

## Routes

All under `/v1/organizations/{org}`, in the `{ data, meta }` envelope.

| Method and path | What it does | Policy action |
|---|---|---|
| `POST /pages` | Create a page (`id?`, `parentId?`, `title?`, `icon?`, `afterId?`); with a client-chosen v4 `id` (KN-1) the same create again answers 200 with the page | `page.create` |
| `GET /pages?parent=<id\|root>` | Children in sidebar order, each with `hasChildren`; cursor-paged | `page.read` |
| `GET /pages/{id}` | The page and its breadcrumb; records a recent visit for a person | `page.read` |
| `PATCH /pages/{id}` | Rename, re-decorate, move (`parentId`) or reorder (`afterId` / `beforeId`) | `page.update` |
| `DELETE /pages/{id}` | Move to the trash with its whole subtree | `page.delete` |
| `POST /pages/{id}/restore` | Bring back exactly what that trashing took | `page.delete` |
| `DELETE /pages/{id}?permanent=1` | Delete a trashed page and its subtree for good | `page.purge` |
| `GET /pages/{id}/doc` | The Yjs document (`state`, base64) and its `seq` | `page.read` |
| `POST /pages/{id}/doc` | Merge a Yjs update; returns the new `seq` and what the caller lacks. KC-2: every merge that changed the document and did not carry `x-keeper-origin: room` (this route, the block routes) is posted to sync-worker's `/internal/rooms/{org}/{page}/apply`, fire and forget, naming the writer (a person, or an agent connection with its name) | `page.update` |
| `GET /pages/{id}/versions?cursor=&limit=` | KC-4: the page's versions, newest first (50 a page, at most 100), `{ versions: [{ id, actor, actorType, reason, via, createdAt }], nextCursor }` | `page.read` |
| `GET /pages/{id}/versions/{ver}` | KC-4: `{ version, state }`, the version's Yjs document as base64; 404 `version_not_found` for another page's | `page.read` |
| `POST /pages/{id}/versions/{ver}/restore` | KC-4: make the page that version's content, written on copies with the editor's minimal-change write and merged with reason `restore`, which always writes a version and keeps the state just before it (so a restore can be undone); reaches the live room like any write. `{ seq, versionId }` (null when nothing changed); 409 `page_in_trash` | `page.update` |
| `GET /pages/{id}/comments?state=open\|resolved\|all` | KC-6: the page's threads in the order they were started (open by default), each `{ id, blockId, resolvedAt, resolvedBy, comments }`; at most 2000 comments | `page.read` |
| `POST /pages/{id}/comments` | KC-6: `{ blockId, body, threadId? }` — a new thread on a block, or a reply on the thread's block; body 1–4000 characters, trimmed; 409 for a page in the trash; event `comment.created` | `page.comment` (owner, admin, builder, viewer) |
| `PATCH /pages/{id}/comments/{cmt}` | KC-6: `{ body }` by the author only (else 404), or `{ resolved }` on a thread's first comment (else 422); events `comment.resolved`, `comment.reopened` | `page.comment` |
| `DELETE /pages/{id}/comments/{cmt}` | KC-6: by the author, or an owner or admin (`page.purge`); the row stays, body emptied, `deleted: true` | `page.comment` |
| `GET /pages/{id}/access` | KC-2: `{ read: true, write }` for the actor — write is `page.update`, a write agent connection, and the page not in the trash; 404 when the actor may not read it. sync-worker's ticket asks it | `page.read` (and `page.update` for `write`) |
| `GET /pages/{id}/blocks` | The block projection, in document order | `page.read` |
| `GET /trash` | Trashed roots, newest first; cursor-paged | `page.read` |
| `GET /favorites`, `PUT` / `DELETE /favorites/{pageId}` | The caller's own favorites | `page.read` |
| `GET /recents` | The caller's own recently opened pages | `page.read` |

Errors are the baseline's codes plus `page_in_trash` (409), `page_cycle` (409) and `doc_too_large` (413). A page that does not exist and an actor without the needed action get the same 404 `not_found`, as everywhere in the baseline. A body over its size limit gets 413; a write that kept losing a race gets 409 `conflict` and can be sent again.

## Depends on

- **membership-worker** — Cloudflare Worker for the Membership org runtime
- **db-migrate** — Applies database migrations to the stage and prod Cloudflare D1 databases
- **policy-worker** — Cloudflare Worker for policy authorization decisions
- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod

## Depended on by

- **api-edge** — the pages facade
- **mcp-worker** — agent reads and writes
- **meetings-worker** — creates, reads and trashes a meeting's page as the actor

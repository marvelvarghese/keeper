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
| `GET /pages?parent=<id\|root>&teamspace=<prj\|none>` | Children in sidebar order, each with `hasChildren`; cursor-paged. KT-2: `teamspace` keeps the top level to one section (`none`: the workspace's own) | `page.read` |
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

## Teamspaces (keeper-teams KT-2)

A page is in one section: a teamspace (`kp_pages.teamspace_id`, a project's
UUID) or, with null, the workspace's own. Every page of a subtree has its top
page's section. `kp_teamspaces` holds a teamspace's name, icon, access mode and
default role; its people are membership-worker's project roles, read with the
caller's role facts on every request.

The section is the base of `src/access.ts`, under grants and restrictions:

| Section | Base access |
|---|---|
| the workspace's | the workspace role, as before |
| an open teamspace | its people by role (`project_admin` full, `project_builder` edit, `project_viewer` view); other members of the workspace, view |
| a closed or private teamspace | its people by role; nobody else, workspace owners included |

A page grant adds someone, a guest too; a restriction cuts a page off from the
base. An API key is in no teamspace.

A grant can also name a group (`{ groupId }`, KT-4): it is each of its people's
while they are in it. The caller's groups come with their authorization context;
when membership-worker cannot answer, pages are 503.

### A member's People, Companies and Tasks (KE-1)

They are ordinary databases under one page, *Knowledge*, restricted to its
member from the moment it is made. `kp_role_databases` (migration 580) says
which database plays which role and which property is which column, by id;
`src/knowledge/roles.ts` reads it. Whether a database is still there and still
the member's to edit, and which columns are left, is asked each time and never
stored, so one restored from the trash is on again.

| Route | Does |
|---|---|
| `GET …/knowledge` | where they are, for the caller only |
| `POST …/knowledge` `{ roles? }` | makes them, or turns them back on |
| `PUT …/knowledge/{role}` `{ databaseId, columns?, allowShared? }` | uses a database the member has; 409 `database_shared` when others can open it |
| `DELETE …/knowledge/{role}` | Keeper stops filling it; the database stays |

**Filling them (KE-2).** meetings-worker posts one meeting to
`…/knowledge/fill`, as its member; the edge has no such route.
`src/knowledge/attendees.ts` says who counts as a person (not the member,
anyone in the workspace or at the member's own domain, rooms, lists or shared
mailboxes) and `src/knowledge/fill.ts` writes them through the row routes'
own handlers. A row is found by address or domain, in any case, or gets an id
derived from the database and the address. `kp_row_fills` (migration 680)
keeps a hash of what Keeper wrote: a cell is written when it is empty and never
was filled, or still holds that. `kp_row_page_links` links a row to the
meeting. Someone in the trash, or gone from it, is not added again.

**What a row is linked to (KE-3).** `GET …/pages/{row}/linked` lists the
meetings a person or company was in and the pages that mention it (from
`kp_links`), newest first, each checked for the reader; `DELETE
…/linked/{page}` takes one off for good. Rows of other databases answer
`listed: false` and keep their backlinks.

**Action items as tasks (KE-4).** meetings-worker posts a meeting's items to
`…/knowledge/tasks`, as the member; the edge has no such route.
`src/knowledge/tasks.ts` picks the place: the meeting's teamspace's Tasks when
it has one the member can edit, else their own. A row's id is derived from the
database, the meeting and the words, and an item that says nearly the same as a
task this meeting made is that task. A task that is there is never changed, and
one a person deleted is not added again. A teamspace's Tasks is set with
`…/knowledge?teamspace=prj_…`.

**Sharing and merging (KE-7).** `…/pages/{row}/share` copies the fields named
of a member's own person or company to a teamspace's row, through the row
routes' own handlers. `kp_row_shares` (migration 730) links the two and is read
for the private row only. A meeting whose page everyone in the teamspace can
open moves on the last-met day of rows that are there; it adds nobody.
`…/pages/{row}/merge/{other}` brings the other's notes, values, relations,
links and files to the row and puts the other in the trash. `kp_row_merges`
remembers it, so a mention of the other, or a meeting with its address, finds
the row that stayed.

`src/knowledge/todos.ts` (KE-5) is the to-do list as tasks, for meetings-worker at
`…/knowledge/todos`; the edge has no such route. It reads the rows that name the
member in any database, and those that name nobody in their own Tasks. A new
to-do, or one moved from the plain list, goes to their own Tasks only when it is
on, theirs to edit, has a status and a day, and is not open to others without
their word. It never makes one. The move is quiet: no automation and no event.

**About me, and finding someone (KE-8).** `PUT …/knowledge/about` makes a page
the member writes about themselves, private and unread until they say
otherwise. meetings-worker asks for its text at `…/knowledge/about-text`, which
answers null unless it is on. `GET …/knowledge/find` looks for a person or
company in the member's databases and in those of teamspaces they can open; it
is the one knowledge route an agent may use, and every row, value and page is
checked against its connection. Neither of the last two is at the edge.

Agents and API keys get a 404 from the rest of `…/knowledge`. The ids of the pages and columns are written
before the pages are made, so a set-up that stopped goes on when asked again.

### What the workspace allows (KT-5)

`kp_workspace_settings` holds four settings, one row per workspace; no row
means everything is allowed. `refusedBySetting` in
`src/handlers/workspace-settings.ts` is asked by each route that a setting
governs, after the access checks, so a 403 `turned_off_by_workspace` tells
nothing to someone who would get a 404. A setting that cannot be read refuses
the act (503).

| Setting | Off refuses | Off leaves |
|---|---|---|
| `guestsAllowed` | sharing with an email, or raising a guest's level | the guests there are; lowering and removing them |
| `publishAllowed` | a new link to a page or a form, opening one to search engines | the links there are, until "Unpublish all" |
| `exportAllowed` | `GET …/pages/{id}/export`, by people, agents and API keys | reading and copying |
| `teamspaceCreation: admins` | creating a teamspace, for all but owners and admins | joining |

`GET`/`PATCH …/workspace-settings` and `POST …/workspace-settings/unpublish-all`
are for people who hold `organization.security.manage`; 404 for anyone else.

A database's rows stay in it, and go where it goes. Events about a page of a
closed or private teamspace, or under a restriction, carry its ids and none of
its words (`src/unnamed-events.ts`), since workspace owners read the audit log. A list
rollup leaves out rows of a closed or private teamspace its own database is not
in. When the database cannot say who may open a page, the answer is 503.

| Method and path | What it does | Who |
|---|---|---|
| `GET /teamspaces?all=1&archived=1` | the caller's, the open and the closed; `all` adds the private ones for workspace owners and admins (settings, not pages) | members |
| `POST /teamspaces` | `{ name, icon?, access?, defaultRole? }`: a project with a neutral name (every member can list projects), its owner's role, the row; a later failure archives the project | `teamspace.create`; people only |
| `PATCH /teamspaces/{prj}` | `{ name?, icon?, access?, defaultRole?, position? }` | its owners, workspace owners and admins |
| `POST /teamspaces/{prj}/archive`, `/unarchive` | archived: its pages stay for its people, no new page at its top (409 `teamspace_archived`) | as `PATCH` |
| `POST /teamspaces/{prj}/join` | an open one, with its default role | `teamspace.join` |
| `PATCH /pages/{id}` `{ teamspaceId }` | move to the top of a section with the whole subtree: full access on every page of it, edit where it lands | |
| `POST /readable-pages` | `{ pageIds, content? }`: which of up to 3,000 pages the caller can open, with `content` the blocks of up to 10; not public, for meetings-worker | an agent too, read-only included, but not with `content` |
| `POST /v1/internal/pages/teamspaces/recheck` | membership-worker only: a teamspace's people changed, so the live rooms of its 200 last edited pages check again; with `left`, somebody who left the workspace, those of the workspace's 200 last edited pages and of the ones shared with them | internal |

## Depends on

- **projects-worker** — makes and archives a teamspace's project

- **membership-worker** — Cloudflare Worker for the Membership org runtime
- **db-migrate** — Applies database migrations to the stage and prod Cloudflare D1 databases
- **policy-worker** — Cloudflare Worker for policy authorization decisions
- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod

## Depended on by

- **api-edge** — the pages facade
- **membership-worker** — tells it when a teamspace's people change (best effort)
- **mcp-worker** — agent reads and writes
- **meetings-worker** — creates, reads and trashes a meeting's page as the actor

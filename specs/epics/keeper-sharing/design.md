# keeper-sharing — design

## 0. What the as-built code fixes before this epic starts

- Authorization today is the workspace role and nothing else:
  `isAllowed` in `apps/pages-worker/src/authz.ts` makes two calls
  (membership-worker's authorization context, then policy-worker's
  `authorize` on a `page.*` action) and every handler calls it. A deny
  answers 404 (`denied`), the same body as "not found". This epic replaces
  the body of that check, not the habit.
- The policy engine has no per-resource grants (`packages/policy-engine`
  decides by role lists only). Page grants are pages-worker's own logic, as
  keeper-core planned.
- The edge already forwards `x-actor-email` to pages-worker
  (`apps/api-edge/src/pages-facade.ts`). Guests are matched on it.
- `saveDoc` in `packages/db/src/pages/repository.ts` writes the document, the
  page's `updated_at`, the version and the whole `kp_blocks` projection in one
  `executeBatch`. The search row and the links join that batch. The
  migration runner cannot create triggers, so nothing else could keep them
  in step.
- `kp_pages` cannot gain a column (`ALTER TABLE ADD COLUMN` is not
  re-runnable under the runner). "Restricted" is a row in a new table, not a
  flag on the page.
- FTS5 works in `node:sqlite` (the `tests/pages-worker` engine) and in D1.
- The sub-page link the editor inserts is an inline `link` whose `href` is
  `/w/<workspace>/p/pg_<32hex>` (`page-editor.tsx`, "Page" slash item). That
  and keeper-collab's page mention are what backlinks read.
- The app is client-rendered except that it already runs on OpenNext as a
  Worker (`apps/web-console-next/wrangler.jsonc`, `main:
  .open-next/worker.js`), so one route can render on the server: the public
  page.
- keeper-core's design said the room and MCP tools would call the access
  function. They are built by keeper-collab (`apps/sync-worker`) and
  keeper-mcp (`apps/mcp-worker`); this epic changes both to call it.

## 1. The resource

Two migrations, the next free numbers at landing time (210 or above, in
tens): `NNN_pages_search` (KS1) and `NNN_pages_sharing` (KS2, with the
public links). Every statement re-runnable.

```
kp_search_docs                  maps a page to its full-text row
  rid            INTEGER PK   the FTS rowid
  page_id        TEXT UNIQUE
  org_id         TEXT
  links_seq      INTEGER      the document seq the search row and links were built from

kp_search_fts                   CREATE VIRTUAL TABLE … USING fts5(org, title, body,
                                tokenize = 'unicode61 remove_diacritics 2')
  rowid          = kp_search_docs.rid
  org            "o" + the org UUID's 32 hex digits, one token
  title          kp_pages.title
  body           the page's block text in document order, newline-joined

kp_links                        who links to whom
  org_id, source_page_id, block_id, target_page_id
  PRIMARY KEY (source_page_id, block_id, target_page_id)
  INDEX (target_page_id)

kp_page_grants
  id             TEXT PK      grt_<32hex>
  org_id         TEXT
  page_id        TEXT
  principal      TEXT         usr_<32hex> (a member) | email:<lowercased address> (a guest) | workspace
  role           TEXT         view | comment | edit | full   (CHECK)
  created_by     TEXT
  created_at, updated_at TEXT
  UNIQUE (page_id, principal)
  INDEX (org_id, principal)

kp_page_restrictions            a page that does not inherit
  page_id        TEXT PK
  org_id         TEXT
  created_by, created_at TEXT

kp_public_links
  page_id        TEXT PK
  org_id         TEXT
  slug           TEXT UNIQUE  22 base62 characters from 128 random bits
  indexable      INTEGER      0 unless the page's full-access holder allows search engines
  created_by, created_at TEXT
```

keeper-core sketched `kp_blocks_fts` over `kp_pages.title` and
`kp_blocks.text`, one row per block. Built instead: one FTS row per page.
Deleting a page's per-block rows from an FTS5 table filters on an unindexed
column, which scans the whole index on every merge; a per-page row is deleted
and rewritten by rowid. The block a hit came from is found after the match,
inside one page (§2.1).

keeper-core's `principal` also allowed `public`. Publishing is its own table
instead, because a public link has a slug and an indexing choice that a grant
does not, and because nothing in the access function should ever match an
anonymous caller.

### 1.1 What the merge writes

`saveDoc` appends, after the block insert, in the same batch:

1. `INSERT OR IGNORE INTO kp_search_docs (page_id, org_id, links_seq) …`
2. `DELETE FROM kp_search_fts WHERE rowid = (SELECT rid FROM kp_search_docs WHERE page_id = $1)`
3. `INSERT INTO kp_search_fts (rowid, org, title, body) SELECT d.rid, …,
   p.title, (SELECT group_concat(text, char(10)) FROM (SELECT text FROM
   kp_blocks WHERE page_id = $1 ORDER BY position)) FROM …` — read from the
   rows the batch just wrote, so no text crosses the wire twice
4. `UPDATE kp_search_docs SET links_seq = <new seq>`
5. `DELETE FROM kp_links WHERE source_page_id = $1`, then one
   `INSERT … SELECT … FROM json_each($links)` with the links `projectBlocks`
   found (it gains a second output: `{ blockId, targetPageId }` for every
   internal page link and page mention, deduplicated)

`updatePage` (a rename) rewrites the FTS row the same way in its batch. A
purge deletes the page's `kp_search_docs`, FTS and `kp_links` rows with the
other dependents. Trash leaves the index alone; search joins `kp_pages` and
skips `trashed_at IS NOT NULL`.

The search migration backfills titles and bodies from `kp_blocks` with
idempotent statements (`INSERT OR IGNORE`, and `INSERT … WHERE NOT EXISTS
(SELECT 1 FROM kp_search_fts WHERE rowid = …)`). Links cannot be backfilled
in SQL (they are in inline content, not in `kp_blocks.text`): a page gets its
links on its next merge, or when `GET …/doc` sees `links_seq` behind the
document's `seq` and rebuilds them in `waitUntil`.

## 2. The access rule and the one function

Levels, in order: none < view < comment < edit < full. Full is edit plus
share, restrict, publish and permanent delete.

**The rule.** Walk from the page up its ancestors. At each page, collect its
grants. Stop after the first page that has a row in `kp_page_restrictions`
(the page itself included). If the walk reaches the top without meeting a
restricted page, add the workspace grant: every member at their workspace
level. The caller's access is the highest collected grant that matches them.
There are no deny entries: a child can be restricted, which cuts inheritance
from above, but nothing subtracts a grant.

**Matching.**
- `usr_…` matches the caller's subject id **only while the caller is a
  member** of the workspace. A member who is removed loses every member
  grant at once, without a cleanup job.
- `email:<address>` matches the caller's `x-actor-email`, lowercased, member
  or not. This is a guest grant. A member's removal from the workspace ends
  those with their address (keeper-release KR-25); one made afterwards works.
- `workspace` matches any member, at the grant's role capped by their
  workspace level. It is how a restricted page is opened back up to
  everyone ("Everyone at Acme: can view").
- The workspace level comes from the role, through the policy engine as
  today: `page.purge` → full, `page.update` → edit, `page.read` → view
  (owner and admin full, builder edit, viewer and billing admin view). One
  call to membership-worker and one to policy-worker per request, the same
  two calls `isAllowed` makes now.
- An agent connection (keeper-mcp's `kp_agent_connections`, named on the
  request by `x-agent-connection-id`, which only mcp-worker and sync-worker
  can set) is capped at its own access (read → view, write → edit) and, when
  it has a root page, at none for any page whose chain does not contain that
  root. Its member's access is the ceiling, as keeper-core decided.
  keeper-mcp enforces this today in `apps/pages-worker/src/agent-scope.ts`
  after `isAllowed`, with its own recursive CTE; KS-5 folds that into
  `resolveAccess`, which already walks the chain, so there is one walk and
  one place.
- Rows: a page of kind `row` cannot be restricted. A row grant (a guest
  shown one task) gives access to that row page; it does not open the
  database or its query.

**The function.** `apps/pages-worker/src/access.ts`:

```ts
resolveAccess(env, caller, orgId, pageIds: Uuid[]): Promise<Map<Uuid, Level>>   // up to 200 ids
requireAccess(ctx, pageId, minimum: Level): Promise<Level | Response>           // the 404 when short
```

One SQL statement walks every chain at once:

```
WITH RECURSIVE chain(start_id, page_id, parent_id, depth) AS (
  SELECT id, id, parent_id, 0 FROM kp_pages
   WHERE org_id = $1 AND id IN (SELECT value FROM json_each($2))
  UNION ALL
  SELECT c.start_id, p.id, p.parent_id, c.depth + 1
    FROM chain c JOIN kp_pages p ON p.org_id = $1 AND p.id = c.parent_id
   WHERE c.depth < 64)
SELECT c.start_id, c.page_id, c.depth, r.page_id AS restricted, g.principal, g.role
  FROM chain c
  LEFT JOIN kp_page_restrictions r ON r.page_id = c.page_id
  LEFT JOIN kp_page_grants g ON g.page_id = c.page_id
```

The ids go in as one JSON parameter, so D1's 100-parameter limit does not
apply; the walk and the matching run in TypeScript over the rows. A page
outside the org, or missing, maps to none.

**Who calls it.** Everything that answers with page data:

| Path | Check |
|---|---|
| `GET/PATCH/DELETE /pages/{id}`, restore, purge, doc, blocks, versions, comments | `requireAccess` at view / edit / full as the action needs; comments need comment |
| `GET /pages?parent=` (the tree), favourites, recents, trash | `resolveAccess` on the listed ids; none is dropped |
| the breadcrumb in `GET /pages/{id}` | cut at the first ancestor the caller cannot read |
| `GET /search`, `GET /pages/{id}/backlinks`, `GET /my-tasks` | candidates filtered through `resolveAccess` |
| `POST /databases/{id}/query` and every database route | keeper-databases' `requireDatabaseAccess` becomes `requireAccess` on the database page |
| the live room's upgrade and every socket write (`sync-worker`) | asks pages-worker; view to join, edit to write |
| every MCP tool (`mcp-worker`) | through pages-worker's routes, or `resolveAccess` for anything that reads D1 itself |

A route-table test enumerates pages-worker's router and fails if a handler
that returns page data does not go through `requireAccess` or
`resolveAccess`.

When grants change, pages-worker tells the page's room (over the service
binding keeper-collab added for MCP writes, or a new one) to re-check its
sockets, and a socket whose holder dropped below view is closed.

Rejected: putting grants in the policy engine. It is a pure function over
role facts and cannot walk a page tree without a database. Rejected: copying
effective access onto every page (materialising). A move or a restriction
high in the tree would rewrite thousands of rows, and the copy is a second
truth to drift. Rejected: deny entries. They make "why can't I see this"
unanswerable, which is keeper-core risk KP-L.

**Restricting** requires full access and writes, in one batch, the
restriction row and a `full` grant to the caller on that page, so a
restricted page always has a holder. A restricted page whose every full
holder has left the workspace can be reclaimed by a workspace owner:
`GET /restricted-pages` lists such pages by title to owners only, and
`POST /pages/{id}/access/reclaim` grants the owner full access with a
`page.access.reclaimed` audit event.

### 2.1 Search

`GET /v1/organizations/{org}/search?q=&cursor=` → `{ results: [{ page,
snippet, blockId }] }`, 20 at a time.

- The query is never passed through as FTS syntax. It is split into words,
  each quoted as a phrase, the last one a prefix (`"plan" "tri"*`), and
  prefixed with the tenant: `org:o<hex> AND (…)`. Raw input like
  `x OR org:o<other>` would otherwise escape the tenant. The statement also
  joins `kp_search_docs.org_id = $org` and `kp_pages.trashed_at IS NULL` as a
  second fence.
- Ranked by `bm25` with title weighted 5:1 over body; the snippet comes from
  `snippet()` with private-use marker characters (U+E000, U+E001), never
  HTML, and the app turns the markers into highlights.
- Up to 60 candidates are read, filtered through `resolveAccess`, and up to
  three rounds are read to fill 20; the cursor carries the rank offset.
- `blockId` is the first block of the page whose text contains the first
  word (`instr(lower(text), lower(?))` over that page's `kp_blocks`), so the
  app opens the page scrolled to it.

### 2.2 Guests

A guest is a signed-in person who holds an `email:` grant in a workspace
they are not a member of. There is no guest table and no guest role.

- **Sharing with an outside email** writes the grant
  `email:<lowercased address>` and sends `page.shared` through
  notifications-worker (a new template; pages-worker joins
  `NOTIFICATIONS_INTERNAL_ACTOR_VALUES` unless keeper-collab already added
  it). With `DEBUG_DELIVERY` on (stage) the response carries the link instead,
  as invitations do. On prod the email delivers once keeper-release KR1 sets
  a sending domain.
- **Signing in.** The guest signs in with an email code at that address, the
  same sign-in as anyone (identity makes the account; `FIRST_WORKSPACE` also
  gives them a workspace of their own, which is harmless and what Notion
  does). The link opens the shared page.
- **What a guest sees.** `GET /v1/shared-with-me` (not org-scoped) lists,
  per workspace where the caller holds email grants, the workspace's name
  and the top shared pages. The workspace name comes from a new internal
  route on membership-worker, `GET /internal/organizations/{org}/summary`,
  which answers only with `x-internal-caller: pages-worker` over the service
  binding. The app's `/w/[workspace]` layout, when membership says the caller
  is not a member, renders the guest frame from that response.
- **Removing a guest.** Settings → Members gains a Guests section for owners
  and admins: each guest email with the number of pages shared, and Remove,
  which deletes their grants (`DELETE /v1/organizations/{org}/guests/{email}`).

Rejected: a `guest` organization role in membership. The role columns of
`membership_role_assignments` and `membership_organization_invitations`
carry CHECK constraints listing the five roles (migration
`020_membership_core`). SQLite cannot alter a CHECK; the table rebuild it
needs is not re-runnable under the runner, and a half-applied rebuild loses
role assignments. A role would also count guests against `limit.members`,
list them in `GET /members` to every member, and force a split of
`organization.invitation.create`, which only owners and admins hold, while a
member with full access to a page must be able to share it with a guest.
Rejected: a `kp_guests` table. Grants already hold everything a guest list
needs, and a second table would have to be kept in step with them.

### 2.3 Publish to web

- `PUT /pages/{id}/public-link { indexable? }` (full access) creates or
  updates the link and returns the slug; `DELETE` removes it.
- `GET /v1/public/pages/{slug}` and `GET /v1/public/pages/{slug}/{pageId}`
  are the only routes without a session. The edge answers them in a new
  `isPublicPageRoute` branch, before `resolveActor`, with a new rate family
  `public_page` (60 per minute per IP; there is no org segment, so only the
  identity bucket applies), and forwards to pages-worker without actor
  headers. pages-worker serves them from a separate router branch that
  never reads actor headers.
- The response holds only: the page's title, icon, cover, its rendered
  `html`, its live, unrestricted child pages (id, title, icon), the
  breadcrumb up to the published root, and `indexable`. No org id, no actor
  ids, no member names, no comments, no versions. A `{pageId}` that is not
  a live, unrestricted descendant of the published page is 404. An inline
  database renders as its title and "Not published".
- `html` is built by `blocksToHtml`, a new export of `packages/blocks`
  (keeper-mcp's package), from the server editor's blocks of a copy of the
  document. It escapes all text; links keep only `http`, `https` and `mailto`;
  internal page links in the subtree become `/s/<slug>/<pageId>` and others
  are dropped; images (when keeper-files has landed) point at
  `GET /v1/public/files/{slug}/{fileId}`, which streams from R2 only a file
  that belongs to a page in the subtree. keeper-release's HTML export reuses
  this renderer.
- Every public response carries `X-Robots-Tag: noindex` (the API is never
  for crawlers) and `Cache-Control: public, max-age=60`; the edge also keeps
  it 60 seconds in `caches.default`. Unpublishing is 404 at pages-worker at
  once and everywhere within 60 seconds.
- The app's `/s/[slug]` and `/s/[slug]/[pageId]` are the one server-rendered
  route: a server component fetches the public route and
  `generateMetadata` emits `<meta name="robots" content="noindex">` unless
  `indexable`. A crawler gets the text and the robots decision in the first
  HTML. The server fetch goes over a service binding from the console Worker
  to api-edge and forwards the visitor's `cf-connecting-ip`, so the rate
  limit counts visitors, not the console Worker.

Rejected: a client-rendered `/s` page that sets or clears the robots meta in
JavaScript. A crawler that does not run JavaScript sees the opposite of the
owner's choice in one direction or the other. Rejected: rendering the public
page from `kp_blocks`. The projection keeps plain text, not marks or links,
so the page would lose its formatting.

## 3. The API

```
# KS1
GET    /v1/organizations/{org}/search?q=&cursor=
GET    /v1/organizations/{org}/pages/{id}/backlinks

# KS3
GET    /v1/organizations/{org}/pages/{id}/access       who has access and why: { entries: [{ principal, role, from: pageId, inherited }] }
PUT    /v1/organizations/{org}/pages/{id}/grants       { principal: { userId } | { email } | { workspace: true }, role }
DELETE /v1/organizations/{org}/pages/{id}/grants/{grt}
PUT    /v1/organizations/{org}/pages/{id}/restriction  restrict (full); DELETE to inherit again
POST   /v1/organizations/{org}/pages/{id}/access/reclaim     owners, orphaned restricted pages only
GET    /v1/organizations/{org}/restricted-pages        owners: restricted pages with no full holder left
GET    /v1/organizations/{org}/shared                  pages granted to the caller whose parent they cannot read
GET    /v1/organizations/{org}/guests · DELETE …/guests/{email}
GET    /v1/shared-with-me                              not org-scoped

# KS4
PUT/DELETE /v1/organizations/{org}/pages/{id}/public-link
GET    /v1/public/pages/{slug} · GET /v1/public/pages/{slug}/{pageId} · GET /v1/public/files/{slug}/{fileId}
```

All but the public routes go through `apps/api-edge/src/pages-facade.ts`
(new anchored patterns) and pages-worker's router (`ORG_SCOPED_RE` gains
`search|shared|guests|restricted-pages`; `/v1/shared-with-me` and
`/v1/public/…` are new non-org branches). `client.pages` in the SDK gains
`search`, `backlinks`, `access`, `grant`, `revokeGrant`, `restrict`,
`unrestrict`, `publish`, `unpublish`; `client.sharing.sharedWithMe` and
`client.publicPages.get` (no token) are new. Grant writes count in the `pages`
family.

## 4. The app

- **cmd-K.** `components/app/search-source.ts` asks `GET /search` for a typed
  query (its header comment already says it is the only file that changes),
  debounced 150 ms; results show icon, title, and the snippet's line in
  faint text with the match in full text colour. Enter opens the page
  scrolled to `blockId`. Empty query keeps Recently visited.
- **Backlinks.** Under the page title, a faint "3 backlinks" that expands to
  the list of linking pages, as Notion places it. Absent at zero.
- **Share dialog.** "Share" in the page's top bar (`PageActions` in
  `components/pages/page-screen.tsx`) opens a 400px popover with two tabs,
  Share and Publish. Share: one field "Email or name" with member
  suggestions, a role menu (Full access, Can edit, Can comment, Can view) and
  "Invite". Below, one line per entry: "Everyone at <workspace>" with its role
  or "No access", each person or email with their role menu (change,
  Remove). An inherited entry shows "from <page>" in faint text and its menu
  says where to change it. Choosing "No access" on the workspace row restricts
  the page. "Copy link" at the foot. A caller below full access sees the list
  read-only.
- **Shared section.** The sidebar gains "Shared" (only when non-empty) above
  Pages: pages granted to the member whose parent they cannot read.
- **Guest frame.** A non-member in a workspace sees the sidebar with the
  workspace name, "Shared with you", and nothing else: no Pages section, no
  New page, no Trash, no Members, no Invite. The workspace switcher lists
  guest workspaces under a "Guest" label.
- **Publish tab.** "Publish to web" (primary). Once published: the URL with
  Copy, "Allow search engines" (off), and "Unpublish".
- **Public page** `/s/[slug]`. No sidebar. A 44px top bar with the page icon
  and title and the breadcrumb within the published tree; the content column
  as on any page; sub-pages as links. Nothing else: no sign-up banner.
- **Settings → Members → Guests**, owners and admins: email, pages, Remove.

New code: `components/pages/share-dialog.tsx`, `components/pages/backlinks.tsx`,
`components/app/guest-frame.tsx`, `src/app/s/[slug]/…`, and plain `.ts`
modules for the access list and snippet parsing so the DOM-less jest suite
can test them.

## 5. MCP tools

`search` gains full text (same route, same filter). `get_backlinks
{ pageId }`. `share_page { pageId, email | userId, role }`: write
connections only, and only when the member holds full access to the page;
it cannot publish (publishing is a person's act). Every existing tool goes
through the access function (KS-5), and a confined connection still cannot
see outside its root.

## 6. Events, secrets, Cloudflare resources

Events: `page.shared`, `page.unshared`, `page.restricted`,
`page.unrestricted`, `page.published`, `page.unpublished`,
`page.access.reclaimed`, each with the actor and, for shares, the principal
kind (member, guest, workspace) and role, never the guest's address in a
webhook payload. One new notifications template (`page.shared`). One new
rate family (`public_page`). One service binding from the console Worker to
api-edge. No new secret, no new bucket or namespace.

## 7. Parity rows covered (`keeper-core/parity-check.md`)

28 share with a member or a guest at view, comment or edit · 29 restrict a
page so other members cannot find it · 30 publish and unpublish · 31 full-text
search of every readable page · 32 backlinks · 33 cmd-K quick find.

## 8. Out of scope

- Teamspaces and groups as principals (keeper-teams).
- Link sharing inside the workspace with "anyone with the link"; share
  expiry; per-guest seat limits or billing.
- Publishing a database's rows; a custom domain or theme for published
  pages; comments from public visitors; "duplicate as template" for visitors.
- Search filters (by author, by date, by database) and search over file
  contents.

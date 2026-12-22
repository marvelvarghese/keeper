# keeper-sharing (KS) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KS1 — full-text search and backlinks | done: KS-1, KS-2, KS-3 merged (stage check pending) | #128, #132, #134 |
| KS2 — one access function | done: KS-4, KS-5, KS-6 merged | #135, #136, #141 |
| KS3 — share, restrict and guests | done: KS-7, KS-8 merged (stage guest check pending) | #139, #161 |
| KS4 — publish to web | KS-9 merged; KS-10 in review (stage checks pending) | #160 |

## KS-1 — as built

- Migration `370_pages_search`: `kp_search_docs` (rid, page, org,
  `links_seq`), the FTS5 table `kp_search_fts (org, title, body)` with
  `unicode61 remove_diacritics 2`, and `kp_links` indexed by target. It
  backfills every page's title and block text, in block order, and runs
  again without doubling a row (tested).
- `saveDoc` writes the page's search row (rewritten from the `kp_blocks` rows
  the batch just wrote) and its links in the same batch as the projection,
  and sets `links_seq` to the document's seq. A rename rewrites the row in
  its batch; a purge deletes the rows and every link from or to the subtree.
- `projectBlocks` reports links by URL (`linkedPages`, from `/p/pg_…` in an
  inline link's href) beside `pageLinks`; an inline database block links to
  its database. `GET …/doc` rebuilds the links after it answers when
  `links_seq` is behind the document.
- An independent review found a new page had no search row until its first
  save, and that the background rebuild could mark links from an older
  document current over a newer merge's. Now `createPage` writes the row in
  its batch, and the rebuild names the seq it read and aborts, writing
  nothing, when the document moved on (both tested).
- The runbook (`apps/pages-worker/docs/runbook.md`) records that `d1
  export` may refuse the virtual table, and how to rebuild the index.

## KS-2 — as built

- `GET /search?q=&cursor=` (`apps/pages-worker/src/handlers/search.ts`):
  the text is rebuilt into quoted words, the last a prefix, fenced by the
  organization token (`src/search.ts`); the statement also joins the
  organization and skips the trash. Ranked by bm25, title 5:1 over body;
  the snippet marks matches with U+E000/U+E001, never HTML; `blockId` is the
  first block holding the first word. 20 a page, the cursor an offset;
  pages outside a confined agent's tree are skipped, up to three rounds of
  60 candidates.
- `GET /pages/{id}/backlinks`: the live pages of the workspace that link to
  the page, last edited first, at most 100.
- The same review found the words, unscoped, also matched the organization
  token: a last word "o" was a prefix of every row's. Now the words match
  `{title body}` only (tested); the word to open at is trimmed of
  punctuation; past the deepest cursor the search ends instead of refusing.
- Both answer through the edge (anchored patterns) and as
  `client.pages.search` and `client.pages.backlinks`, with tests. A query
  trying `x OR org:o<other>` finds nothing outside the caller's workspace
  (tested, with several shapes of it).

## KS-3 — as built

- cmd-K (`components/app/search-source.ts`) asks the search route once the
  typing pauses (150 ms) and lists its results first, each with its snippet,
  the matched words highlighted from the markers (`lib/search-snippet.ts`,
  plain text, never HTML); then the title matches this device knows, so it
  still works offline. Enter opens the page at `#block-<id>`. An empty query
  still shows recent pages.
- A page with backlinks shows a faint count under its title that opens to
  the list (`components/pages/backlinks.tsx`); meeting pages leave it out.
- MCP `search` matches body text through the search route and shows each
  page's snippet with the matches in `**`; `get_backlinks` lists linking
  pages, inside the page envelope. The manifest test pins it.
- **Not checked on stage yet:** a word typed a moment ago found by cmd-K
  (needs a signed-in browser).

## KS-4 — as built

- Migration `380_pages_sharing`: `kp_page_grants` (role CHECK view, comment,
  edit, full; unique per page and principal), `kp_page_restrictions`,
  `kp_public_links`.
- `apps/pages-worker/src/access.ts`: `resolveAccess` walks every page's
  chain in one statement (the ids as one JSON parameter) and decides in
  `decideAccess`, tested as a table (inherit, restrict, nested restrict,
  workspace grant capped by the member's level, guest by email, removed
  member, unknown role). The workspace level comes from the policy engine,
  asked once per request: purge → full, update → edit, comment → comment,
  read → view.
- `isAllowed` sends every page action through it: on a page, the caller's
  level there; with no page, their workspace level. So every existing route
  goes through the one function without a rewrite of each.
- The tree, title search, All pages, favourites, recents, trash, search,
  backlinks and My tasks are filtered through it; a breadcrumb stops below the
  nearest ancestor the caller cannot open.
- `tests/pages-worker/src/access.test.ts` reads the router's page handler
  tables and fails unless each table and method is called on a restricted
  page and answers 404 to members it was not shared with.
- **The independent review (required before merge) found three high
  findings, all fixed with tests that failed before:**
  - Creating under a parent checked only the workspace level. It now needs
    edit on the parent.
  - A move checked only the page. It now needs edit where the page lands
    and readable anchors. Crossing a restriction (into or out of one) needs
    full on the page.
  - Trash, restore and purge took whole subtrees after checking only their
    root. Now every page they would touch must be reachable (edit, or full
    to purge), else 409.
- **Medium and low findings, also fixed:**
  - a chain cut by the 64-level walk fails closed instead of falling back
    to the workspace rule;
  - the inbox leaves out items on pages the member can no longer open;
  - writing a row's values decides access before saying anything about the
    row;
  - a cover file must belong to a page the caller can open;
  - email grants match only people, never an API key acting with its
    creator's email;
  - moderating others' comments stays with workspace owners and admins.
  - Lists stay gated on membership, so a guest sees no lists until KS-7
    gives them theirs.
- **A second reviewer verified the fixes** and found one more gap, now fixed
  with a test that failed before: restoring a page whose place is gone
  brings it back at the top level. That needs the workspace level, plus full
  on the page if it would leave a restriction.
  - The subtree checks now select exactly the pages the repository's
    statements take (trash walks every descendant, restore takes every row
    trashed with the root).
  - Restore names an enclosing trashed page only to a caller who can open it.
  - Known and accepted: the inbox's unread count still counts items on pages
    now hidden; a restricted page moved into a subtree between the check and
    the write could be trashed with it (a two-statement window); a member
    with edit but not full cannot move pages into or out of a restricted
    area (the stated rule).
- With no grants every existing test passes; no route writes a grant yet
  (KS-7). One test changed: it pinned which policy action each route asked,
  and every route now asks for the caller's workspace level (four actions,
  once per request).

## KS-5 — as built

- The live room admits a socket at view or above and drops updates from
  anyone below edit (as since KC-2, now decided by the access function
  through pages-worker's `GET …/access`).
- It re-checks every socket when pages-worker asks
  (`POST /internal/rooms/{org}/{page}/recheck`; pages-worker's
  `roomRecheck`, which KS-7's grant writes call) and every five minutes
  while anyone is there. Someone who can no longer open the page is closed
  (4403); someone who can now only read keeps reading and is told their
  edits are not kept (tested in `tests/sync-worker`).
- An agent connection is capped inside `resolveAccess`: read at view,
  write at edit, and none outside its root page's tree or under a root in
  the trash. The member's own access stays the ceiling (tested in the rule
  table).
- **Independent review (required before merge):**
  - **High: edits waited up to five minutes to save.** Joining set the
    re-check alarm, and a save only armed its own two-second alarm when none
    was set. Saves now keep the sooner of the two (tested without clearing
    the alarm by hand).
  - **High: nothing calls the room re-check yet.** No route writes a grant
    in KS-5; KS-7's grant, restriction and guest routes call it for the
    page and the pages under it.
  - **Medium: the MCP hidden-page test proved too little.** It now checks
    that each tool asked pages-worker about the hidden page, was refused,
    said not found, and wrote nothing after.
  - **Low, also done:** the re-check asks four people at a time, and a
    person it closes leaves no record behind.
  - **Accepted and noted:**
    - edits typed in the two seconds before losing edit access are refused
      as that person, and that refusal closes their socket;
    - a write connection is capped at edit, so it cannot move a page across
      a restriction or restore one out of it.
- `tests/mcp-worker` calls every tool that names a page, database or row
  on one outside access and gets not found. Each tool that names none is
  listed with why, and the test fails if a new tool is in neither list.

## KS-10 — as built

- `/s/[slug]` and `/s/[slug]/[pageId]`
  (`apps/web-console-next/src/app/s/…`) are server components, rendered per
  request (`force-dynamic`).
  - They fetch the public route once per request (React `cache`), shared by
    `generateMetadata` and the page.
  - `generateMetadata` writes `<meta name="robots" content="noindex,
    nofollow">` unless the owner allowed search engines, so a crawler reads
    both the text and the robots choice in the first HTML.
  - `components/public/public-page.tsx` renders the page: no sidebar; a 44px
    top bar with the icon, title and breadcrumb within the published tree; a
    preset cover; the escaped HTML; sub-pages as links.
- The console reaches api-edge over a service binding and forwards the
  visitor's `cf-connecting-ip`, never their cookies or token. The edge's
  per-IP limit therefore counts visitors (`src/lib/public-page-server.ts`).
- The Share dialog's Publish tab (`components/pages/publish-panel.tsx`):
  - "Publish to web";
  - once published, the address with Copy, "Allow search engines" (off by
    default) and "Unpublish";
  - read-only below full access.
- Tests: `tests/web-console-next/src/public-page.test.ts` covers path
  validation, links within the tree, robots, the headers sent to the edge,
  the binding choice and the Publish tab's model. `next build` compiles both
  routes as server-rendered.
- **Departure: two service bindings, not one.** The console deploys from
  one `wrangler.jsonc` for every environment (the deploy renames the Worker
  and passes no `--env`), so it binds `keeper-api-edge-stage` and
  `keeper-api-edge-prod` and each console picks its own at runtime.
- **Checked on stage (2026-12-22), through the API only:** full-text search
  answers with body snippets (keeper-stage MCP `search`).
- **Not checked on stage yet (needs a signed-in browser, the user's step):**
  - a published page opens signed out at `/s/<slug>` and answers 404 within
    60 seconds of unpublishing;
  - the robots meta follows "Allow search engines";
  - the edge sees the visitor's address through the binding;
  - parity rows 28–33 (share, restrict, publish, full-text search,
    backlinks, cmd-K) in the app.

## KS-9 — as built

- `GET`, `PUT` and `DELETE …/pages/{id}/public-link`
  (`apps/pages-worker/src/handlers/public-pages.ts`).
  - Reading the link needs view.
  - Publishing and unpublishing need full access, and must come from a
    member: not a guest, an agent connection or an API key.
  - Only a page can be published, not a database, a row or a page in the
    trash.
  - The slug is 22 base62 characters from 128 random bits (`newPublicSlug`).
    Publishing again keeps the slug and only changes `indexable`. The events
    are `page.published` and `page.unpublished`.
- `GET /v1/public/pages/{slug}` and `…/{slug}/{pageId}` need no session.
  - pages-worker answers them in a router branch that never reads an actor
    header.
  - The published tree is the page plus the live pages of kind `page` below
    it. A restricted page, and everything under one, is not in it. Neither
    are databases and rows (`packages/db/src/pages/public-links.ts`).
  - The answer holds only the title, icon, a preset cover, the HTML, the
    children, the breadcrumb within the tree, and `indexable`. A test
    checks that no org id, actor id, member, comment, or page outside the
    tree appears.
- `blocksToHtml` is keeper-release's renderer (`packages/blocks/src/html.ts`,
  KR-6), written to this task's spec and landed first. It escapes every
  text and attribute, and links keep only http, https and mailto. KS-9 adds
  `anonymousMentions`, so a mention shows "@" without the member's name.
  Public pages call it with:
  - links to pages in the tree rewritten to `/s/<slug>/<pageId>`;
  - "Page not published" in place of a page outside the tree;
  - an inline database as "<title> (not published)";
  - no links to Keeper files.
- The edge (`apps/api-edge/src/public-pages-facade.ts`) answers these routes
  before any session is resolved.
  - Only the request id and traceparent are forwarded, never credentials or
    actor headers.
  - Its paths are strict: a 22-character slug and an optional
    `pg_<32 hex>`.
  - The new `public_page` rate family allows 60 a minute per IP and ignores
    bearer tokens. The 61st request gets 429 (tested).
  - Every answer carries `X-Robots-Tag: noindex`. A 200 or 404 is kept 60
    seconds in `caches.default` only (`s-maxage=60`, `max-age=0`).
- SDK: `client.pages.publicLink`, `publish` and `unpublish`, plus
  `client.publicPages.get`, which sends no credential (a new `anonymous`
  request option).
- **Independent review (required before merge).** It found no high issues.
  Each finding fixed here has a test that failed before the fix:
  - **Medium: an inline database block could show a restricted page's
    title.** This covered a restricted database, or any restricted page
    named as a database. It now shows the title only of a live,
    unrestricted database that sits on a published page.
  - **Low, fixed:**
    - Browsers no longer keep a copy for another 60 seconds.
    - A 429 or a 5xx is `no-store`.
    - A malformed sub-page id never reaches pages-worker.
    - A purge deletes the page's public link.
    - A guest with full access cannot publish.
    - The breadcrumb walk stops on a cycle.
  - **Accepted:**
    - The per-IP limit is counted in each isolate, as the public file
      downloads are, not in the durable limiter.
    - Restricting a published page leaves it published; the Publish tab says
      so.
    - Restoring a trashed published page brings its link back.
    - Two first publishes at once write two events.
- **Not done here:** images that are Keeper files are left out of public
  pages. Design §2.3's `GET /v1/public/files/{slug}/{fileId}` route is not
  built. Outside http(s) images are kept.

## KS-6 — as built

- An independent reviewer who wrote none of KS-4 or KS-5 reviewed the access
  function, every call site, the FTS query builder, how emails are matched
  and connection scopes:
  [reviews/KS-6-security-review.md](reviews/KS-6-security-review.md).
  It found one high, four medium and three low issues. All but one are fixed,
  and each fix has a test that failed before it. The high one: All pages'
  cursor named restricted pages' titles. Cursors of All pages, the tree and
  the trash are now sealed (AES-GCM, bound to the workspace and the list).
- **Open, the user's decision:** stage's identity-worker returns sign-in
  codes (`DEBUG_DELIVERY`), so on stage anyone can sign in as any email,
  including a guest's.
- Three leak tests run in CI (`tests/pages-worker/src/leak.test.ts`):
  - **The tree:** a restricted page is absent from another member's tree,
    All pages, title search, breadcrumbs, recents, favourites, trash and
    backlinks.
  - **Search:** a word only in a restricted page is not found by title,
    body, prefix, case, accents or 13 shapes of FTS syntax.
  - **MCP:** the requests `list_pages`, `search`, `get_page` and
    `query_database` send, made with a real agent connection, return
    nothing outside the member's access or outside the connection's root.
    These are tested at pages-worker, which decides. mcp-worker's own suite
    already proves each tool asks pages-worker and says not found.

## KS-7 — as built

- Routes (`apps/pages-worker/src/handlers/sharing.ts`, design §3): `GET
  …/pages/{id}/access` lists every grant on the page and above it with where
  it comes from, the caller's level, `canShare` and the nearest restriction;
  `PUT …/grants` and `DELETE …/grants/{grt}`, `PUT`/`DELETE …/restriction`,
  `POST …/access/reclaim`, `GET /restricted-pages`, `GET /shared`, `GET
  /guests`, `DELETE /guests/{email}` and `GET /v1/shared-with-me`. Every
  change needs full access on the page (owners and admins for guests,
  owners for reclaim) and tells the rooms of the page and the pages under it
  to re-check their sockets (KS-5).
- Restricting writes the restriction and a full grant to the caller in one
  D1 batch (`packages/db/src/pages/sharing.ts`, `restrict`).
- An email grant sends `page.shared` through notifications-worker; with
  `DEBUG_DELIVERY` on (stage only, in `wrangler.template.jsonc`) it answers
  the link instead, as `inviteLink`.
- Shared-with-me names each workspace through membership-worker's new
  internal route `GET /v1/internal/membership/organizations/{org}/summary`,
  which answers only pages-worker over its binding.
- The edge passes each route through anchored patterns in
  `apps/api-edge/src/pages-facade.ts`; the SDK has `client.pages.access`,
  `grant`, `revokeGrant`, `restrict`, `unrestrict`, `reclaim`,
  `restrictedPages`, and a new `client.sharing` with `sharedWithMe`,
  `shared`, `guests` and `removeGuest` (vitest).
- Two stale expectations in `tests/contracts` (the comment and version
  error codes, the `page.comment` action) were brought up to date so the
  contracts suite passes.
- `tests/api-edge`: the facade suites read the rendered `wrangler.jsonc`, so
  run each Worker's `pnpm wire:fixture` first. Four older suites
  (org, auth, projects, mcp) still fail locally on their comment stripper,
  which takes the `//` in `https://stage.memorize.work` for a comment;
  untouched here.

- **Independent review (required before merge).** Every finding is fixed
  with a test that failed before (`tests/pages-worker/src/sharing.test.ts`,
  "KS-7 review"; `tests/api-edge/src/pages-facade.test.ts`):
  - **High: sharing failed through the edge.** The edge forwarded a body
    only on POST and PATCH, so `PUT …/grants` reached pages-worker empty
    (400). It now forwards the body of that PUT; favourites and the
    restriction still send none.
  - **Medium: a grant could lower the last full holder** of a restricted
    page to view. The rule that a restricted page keeps a member at full
    now sits inside the SQL of both the upsert and the delete (409), which
    also closes the race of two unshares at once (low).
  - **Medium: `GET …/access` named pages above** that the caller cannot
    open, and who held them. Grants on such pages are left out (the
    workspace's own entry stays, untitled), and so is the title of a
    restriction there.
  - **Low:** API keys can no longer share, unshare or lift a restriction
    (sharing is a person's act); a guest with full access cannot restrict
    (403: the restricter's grant is a member's, so it would lock the
    workspace out); events are design §6's `page.shared`, `page.unshared`,
    `page.restricted`, `page.unrestricted` with the principal's kind, never
    an address, and removing a guest writes one per page; reclaim checks
    the page itself instead of its place in a list that stopped at 200.
  - **Accepted:** shared-with-me and `/shared` still list at most 200 pages
    per workspace; a member at view sees the emails of other guests on the
    same page in its access list (the Share dialog shows the list
    read-only, as designed).

## KS-8 — as built

- **Share dialog** (`apps/web-console-next/src/components/pages/share-dialog.tsx`):
  "Share" in the page's top bar opens a 400px popover with Share and
  Publish tabs (Publish reads "Publish to web is coming" until KS-10). Share
  has "Email or name" with member suggestions, the role menu (Full access,
  Can edit, Can comment, Can view) and Invite; then one row for "Everyone
  at <workspace>" and one per person (by member name, never an id) or
  email, each with a role menu (change, Remove). An inherited row reads
  "from <page>" in faint text and its menu says to change it there, with a
  link. "Copy link" at the foot. Without `canShare` the list is read-only.
  A 409, 403 or 404 shows as one line in the dialog; on stage the
  `inviteLink` of an email share shows with a copy button. The rows, the
  menus and what each workspace choice does are plain data in
  `src/lib/sharing.ts`.
- **Shared** in the sidebar (`components/pages/sidebar-pages.tsx`), above
  Pages and only when `GET …/shared` is non-empty, as flat links.
- **Guest frame** (`components/app/guest-frame.tsx`, wired in
  `app-frame.tsx`): under `/w/<slug>` the frame asks `GET
  /v1/shared-with-me` once the person's workspaces are known; a slug that
  is not theirs but is listed there opens with the workspace's name,
  "Shared with you" and those pages, and nothing else (no Pages, New page,
  Trash, Members, Invite, quick find, New note or Settings). Any other
  address there goes to the first shared page. The page screen runs as for
  a member with the workspace from the address; the room makes a view
  guest's editor read-only, and the comment box follows the page's level.
  The switcher lists guest workspaces under "Guest".
- **Share link** `/shared/<org>/<page>` (`components/auth/shared-link-screen.tsx`):
  signed out, sign in and come back; a member goes to `/w/<slug>/p/<page>`,
  a guest to the same address (the guest frame), anyone else is told the
  page was not shared with the address they signed in with. Landing
  (`lib/landing.ts`) follows a share link even with no workspace, and sends
  a person with no workspace but shared pages to the first of them.
- **Settings → Members → Guests**, owners and admins only: email, pages,
  Remove behind a confirmation (`client.sharing.guests`, `removeGuest`).
- **MCP `share_page { pageId, email | userId, role }`** (`apps/mcp-worker`),
  a write tool, idempotent like the others. pages-worker's `PUT …/grants`
  accepts an agent only through `isMcpShare`: the request came from
  mcp-worker over its binding (`x-internal-caller: mcp-worker` on the
  internal host), on a write connection, and the connection's member is a
  member at full on the page by the access function; the connection's own
  scope (root, write cap) must reach the page too. Restricting, unsharing
  and publishing stay refused for agents.
- Tests: `tests/web-console-next/src/sharing.test.ts` and `guest.test.ts`
  (the access-list rows and menus, read-only without `canShare`, the
  workspace row's choices, inviting, the share link, the guest frame and
  landing decisions); `tests/pages-worker/src/sharing.test.ts` "KS-8
  share_page through mcp-worker"; `tests/mcp-worker` "share_page (KS-8)"
  and the manifest and hidden-page lists.
- **Not checked on stage yet:** a guest signing in with the shared email
  sees only that page; a restricted page vanishes for others (needs
  signed-in browsers and a guest account, which the user has not approved).
- Pre-existing, untouched: `tests/mcp-worker`'s "every tool is either called
  here on a hidden page or named" fails on `main` already, because
  `aggregate_database` and `export_page` are in neither list;
  `tests/pages-worker` lint reports an unused import in `access.test.ts`.

- **Independent review (required before merge).** The reviewer was given the
  diff and the design. It found nothing high or medium. In particular it
  found `share_page` reachable only from mcp-worker by a write connection
  whose member holds full access, and no escalation through it.
  It found five low issues. Each is fixed and has a test that failed before
  the fix (`tests/web-console-next/src/sharing.test.ts` and `guest.test.ts`,
  "KS-8 review"):
  - A guest holding full access was offered workspace choices that the API
    refuses, and saw members as "A former member". The workspace row is now
    read-only for a guest, and members show as "A workspace member".
  - After a share, the Guests list stayed stale, and after a guest was
    removed, the access list stayed stale. Both now refresh the pages and
    the guests list (`keysAfterSharingChange`).
  - A guest briefly saw member screens (and their 404s) before being moved
    to a shared page. The frame now renders nothing until then
    (`guestHoldsScreen`).
  - A guest's offline edits were never sent. The device-sync hooks now
    follow the shown workspace, which includes a guest's.
  - When the share link's lookup failed, the page said "not shared". It now
    says so and offers Try again.

## Departures from the design

- **KS-8: `share_page` gives view, comment or edit only**, to a member or an
  email, never full access or the workspace, and never lowers someone who
  holds full on the page: full access would let an agent hand out
  restriction and publishing, which design §5 keeps a person's act.
- **KS-8: the workspace row has a third value, "By role"**: an unrestricted
  page shows it (each member at their workspace role); on a page restricted
  here, choosing it lifts the restriction. "No access" restricts an
  unrestricted page, and on a restricted one removes the workspace's grant.
- **KS-8: the guest frame is decided in the app frame**, by comparing the
  person's workspaces with shared-with-me, not by a membership call in the
  `/w/[workspace]` layout; the effect is the same and no route asks twice.
- **KS-8: a guest has no Settings, quick find or New note**; Log out and the
  person's own workspaces are in the guest frame's switcher.
- **KS-8: Shared rows are flat links** (as Favorites), not expandable trees.

- **KS-2: access is the workspace role and the agent's page tree** until
  KS-4's one function; results are checked page by page against the tree.
- **KS-5: `agent-scope.ts` keeps its subtree check** as a second fence
  beside the access function, which now decides an agent's scope too; it
  goes once every route reads the scope from the function alone.
- **KS-4: migration 380.**
- **KS-9: no public file route yet**, so a published page leaves out
  pictures stored in Keeper (outside pictures show).
- **KS-6: the MCP leak test runs at pages-worker** with the tools' own
  requests, not through mcp-worker, whose test package cannot load
  pages-worker's database harness.
- **KS-1: migration 370**, the next free number in tens.
- **KS-1: an inline database block counts as a link** to its database page,
  so the database lists the page that shows it among its backlinks.

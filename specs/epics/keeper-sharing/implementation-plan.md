# keeper-sharing — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KS-<n>-<slug>` branch with the `Orun-Task: KS-<n>` trailer, following
`docs/keeper/STATE.md` §5. Every task in KS2–KS4 touches who can see what,
so each pull request gets an independent review before it merges (STATE §5
step 5), and KS-6 is a separate, whole-system review on top of those.

## KS1 — full-text search and backlinks

Search and backlinks first, because they change no access and they give the
access work its hardest consumer (search) before the function exists. The
merge learns to write the FTS row and the links in its batch; the routes,
the edge and the SDK follow; then cmd-K, the backlinks line and the MCP tools.
While no grant exists, search filters by workspace role, which is exactly
right.

**Done when**
- the search migration creates the index and backfills every existing page's title and body, and re-running it changes nothing
- a merge and a rename update the page's search row in the same batch; a purge removes it
- a word typed a moment ago is found by cmd-K on stage, and Enter opens the page at the block
- a query of `x OR org:o<another org>` returns nothing from another workspace (test)
- a page that links to another (sub-page link or mention) is listed in the target's backlinks
- MCP `search` matches body text and `get_backlinks` lists linking pages

Tasks:
- KS-1: the search index and `kp_links`, written by the merge in its batch, with the backfill
- KS-2: search and backlinks routes through the edge and the SDK
- KS-3: cmd-K on full text, the backlinks line on a page, and the two MCP tools

## KS2 — one access function

The grants and restrictions tables and `resolveAccess`, then every path
through it: pages-worker's routes first, then the live room and the MCP
tools. No route can write a grant or a restriction in this milestone, so
every answer stays what it was (a test runs the existing suites with empty
tables and asserts no change); the function is dark until KS3. KS-6 is the
independent review and the three leak tests, which insert grants through
the repository. KS3 does not start until KS-6 has merged.

**Done when**
- `resolveAccess` answers the rule in design.md §2 for every case in its table test (inherit, restrict, nested restrict, workspace grant, guest, removed member, connection root)
- the route-table test fails when any page-data handler skips the function
- the room refuses a socket for a caller without view, and drops writes from a caller below edit
- every MCP tool returns not found for a page outside the caller's access or the connection's root
- the review's report is linked from the status file, its findings fixed with tests that failed before
- the three leak tests (tree, search, MCP) run in CI under the verify profile and pass

Tasks:
- KS-4: grants and restrictions tables, `resolveAccess`, and every pages-worker route through it
- KS-5: the live room and every MCP tool through the access function
- KS-6: independent security review and the three leak tests

## KS3 — share, restrict and guests

The write side and the screens. Grant and restriction routes, the access
list ("who has access and why"), guest grants with the `page.shared` email,
shared-with-me with the membership summary route, the reclaim path for
owners, the guests list; then the Share dialog, the Shared section, the
guest frame and `share_page`.

**Done when**
- the Share dialog invites a member or an outside email at each role and lists every entry with where it comes from
- choosing No access for the workspace restricts the page; it leaves another member's tree, search and MCP list_pages
- a guest who signs in with the shared email sees only that page and its children, in the app and over an MCP connection they create
- removing a guest in Settings → Members removes their access at once
- a page restricted to a member who then leaves can be reclaimed by an owner, with an audit event

Tasks:
- KS-7: grant, restriction, access, shared, guest and reclaim routes, the summary route, the `page.shared` email, edge and SDK
- KS-8: the Share dialog, the Shared section, the guest frame, Settings guests, and `share_page`

## KS4 — publish to web

The public link, the public route at the edge with its rate family and
cache, the HTML renderer, then the server-rendered `/s/[slug]` and the
Publish tab. The close-out ticks rows 28-33.

**Done when**
- a published page opens signed out at `/s/<slug>`, with sub-pages, and nothing from the workspace beyond that subtree (test on the response shape)
- its HTML carries noindex unless Allow search engines is on, in the server-rendered first response
- unpublishing answers 404 at once from pages-worker and everywhere within 60 seconds
- 61 anonymous requests in a minute from one address get a 429 on the last
- rows 28-33 in `keeper-core/parity-check.md` carry the date they were done on a deployed environment

Tasks:
- KS-9: public links, the public routes at the edge, `blocksToHtml`, and public files
- KS-10: the `/s/[slug]` server-rendered page, the Publish tab, and the parity close-out

## Sequencing note

KS1 needs keeper-core KP1 only, plus keeper-mcp (KM) for KS-3's tools. KS2
needs keeper-mcp (the MCP worker and `kp_agent_connections`), keeper-collab
(the room in `sync-worker` and the comments routes) and keeper-databases
(`requireDatabaseAccess`): KS-5 changes code those epics wrote, so it lands
after them. If keeper-collab or keeper-databases has not landed when KS-4
does, their routes adopt the function when they land, and KS-6's review
covers whatever exists then; the leak tests grow with them. KS-9 needs
`packages/blocks` (KM) and, for images, keeper-files' R2 bucket. The guest
email reaches real inboxes on prod only after keeper-release KR1; until then
guests are tested on stage with `DEBUG_DELIVERY`. keeper-release must not
make the repository public before KS-6 has passed.

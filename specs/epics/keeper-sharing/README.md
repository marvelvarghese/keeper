# Epic: keeper-sharing (KS)

**Keeper today lets every member of a workspace read every page, finds pages
by title only, and has no way to show a page to anyone outside. This epic
adds what makes a workspace shareable: full-text search, backlinks, page
grants that inherit down the tree, guests, and publish to web. The idea that
keeps it safe is one function: `resolveAccess` in pages-worker computes a
caller's access to a set of pages from the nearest restricted ancestor's
grants, and every read path — the page routes, the tree, search, backlinks,
the database query, the live room and every MCP tool — calls it. There is
no second implementation to drift, and an independent review with three leak
tests (the tree, search, MCP) gates it before any grant can be written.**

When this ships a member types any word into cmd-K and finds the page, sees
which pages link to the one they are on, shares a page with a colleague or an
outside email at view, comment, edit or full access, restricts a page so
other members cannot find it, and publishes a page that opens signed out.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KS** (KS1–KS4) |
| Owner(s) | `apps/pages-worker` (search index, links, grants, the access function, public links) · `packages/db` (migrations, repository) · `apps/api-edge` (routes, the public route and its rate family) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (cmd-K, backlinks, Share dialog, guest frame, `/s/[slug]`) · `apps/mcp-worker` and `apps/sync-worker` (adopt the function) · `apps/membership-worker` (one internal summary route) · `apps/notifications-worker` (one template) |
| Builds on | keeper-core KP1 as built; `keeper-mcp` (KM: MCP worker, agent connections, `packages/blocks`); `keeper-collab` (the live room in `sync-worker`, comments); `keeper-databases` (KD: `requireDatabaseAccess`) |
| Changes | Adds the search index, `kp_links`, `kp_page_grants`, `kp_page_restrictions` and `kp_public_links`; routes for search, backlinks, grants, shared-with-me and public pages; one rate family; the Share dialog, guest frame and public page in the app. Replaces the workspace-role check on every page path with the access function. |
| Decisions locked | (1) One access function, called by everything; nothing reads `kp_page_grants` but it. (2) Access is the nearest restricted ancestor's grants plus every grant on the way to it; no deny entries. (3) A guest is not a baseline member: a guest is a signed-in person with grants and no membership. (4) The merge writes the search row and the links in its own batch; there are no triggers. (5) A row inherits its database; only pages and databases can be restricted. (6) Published pages are noindex unless the owner opts in. |
| Gate | KS1 is user-visible (search, backlinks) and changes no access. KS2 changes no answer, because nothing can write a grant yet; KS3, which lets anyone write one, starts only after the KS-6 review has passed. KS3 is the first time access differs between members. |
| Shipped as | |

## Read order

1. `design.md` — the tables, the access rule and the function, guests, the routes, the screens
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KS1 — full-text search and backlinks | FTS5 index and `kp_links` written by the merge, search and backlinks routes, cmd-K on full text, MCP search on text | a word typed a moment ago is found by cmd-K |
| KS2 — one access function | grants and restrictions tables, `resolveAccess`, every path through it, the review and the leak tests | the review passed and the three leak tests gate CI |
| KS3 — share, restrict and guests | grant routes, guest invites, shared-with-me, the Share dialog, the guest frame, `share_page` | a guest sees one page only; a restricted page vanishes for others |
| KS4 — publish to web | public links, the public route at the edge, server-rendered `/s/[slug]` | a published page opens signed out; rows 28-33 verified |

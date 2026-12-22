# keeper-sharing (KS) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KS1 — full-text search and backlinks | done: KS-1, KS-2, KS-3 merged (stage check pending) | #128, #132, #134 |
| KS2 — one access function | KS-4 merged; KS-5 (room, agents, MCP) in review | #135 |
| KS3 — share, restrict and guests | | |
| KS4 — publish to web | | |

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

## Departures from the design

- **KS-2: access is the workspace role and the agent's page tree** until
  KS-4's one function; results are checked page by page against the tree.
- **KS-5: `agent-scope.ts` keeps its subtree check** as a second fence
  beside the access function, which now decides an agent's scope too; it
  goes once every route reads the scope from the function alone.
- **KS-4: migration 380.**
- **KS-1: migration 370**, the next free number in tens.
- **KS-1: an inline database block counts as a link** to its database page,
  so the database lists the page that shows it among its backlinks.

# KS-6 — independent security review of the access function and its callers

Reviewer: a fresh agent that wrote none of KS-4 or KS-5. It was given the
code and design §2, not the authors' conclusions. Date: 2026-12-22.

## Scope

`apps/pages-worker/src/access.ts` (`resolveAccess`, `decideAccess`, `isAllowed`)
and every caller in pages-worker: tree, breadcrumbs, title search, All pages,
recents, favourites, trash/restore/purge, backlinks, full-text search, inbox,
comments, files and covers, databases and rows, documents, versions, move,
create, and the KS-7 sharing routes. It also covered the FTS query builder
(`src/search.ts`), how guest emails are matched, and agent connection scopes
(`agent-scope.ts`, the agent cap, mcp-worker's tools and sync-worker's room
access).

## Findings and what was done

Each finding has a test in `tests/pages-worker/src/leak.test.ts`
("KS-6 review"). Every one of those tests failed before its fix.

| # | Severity | Finding | Fix |
|---|---|---|---|
| H1 | high | The All pages cursor (`?all=1&sort=title`) was base64 JSON built from the last row read *before* filtering. Walking it named the title and id of every page, restricted pages included. | The cursors of All pages, the tree and the trash are sealed (`src/cursor-seal.ts`): AES-GCM under a key derived from the worker's secret, bound to the workspace and the list. A cursor from another list or workspace is refused. |
| M1 | medium | All pages named an entry's top-level `root.title` even when the caller cannot open the root. | Such an entry stands as its own root. |
| M2 | medium | An agent connection could be rooted at a page its member cannot open. The confined listing then returned that root's title. | Creating one needs view on the root (edit for a write connection), and the answer is 404 otherwise. The confined listing shows the root only while the member may open it. |
| M3 | medium | `GET …/access` showed sharing details to anyone at view: titles of pages above, and other guests' addresses. | Grants on pages above that the caller cannot open are left out (KS-7 review), and a guest sees no other guest's address. |
| M4 | medium (stage) | Stage's identity-worker has `DEBUG_DELIVERY` on, which returns sign-in codes. So anyone can sign in on stage as any email and take over that email's guest grants. | **Open: the user's decision.** Stage sign-in for testing relies on it, and prod has it off. |
| L1 | low | The tree's and the trash's cursors named the last row read, which may be hidden. | Sealed, as in H1. |
| L2 | low | Moving a page across a restriction did not re-check its live rooms (up to 5 minutes). | The move re-checks the rooms of the page and the pages under it. |
| L3 | low | Search returned a cursor with zero results when hidden pages matched, which told the caller that hidden matches existed. | A page of results the caller cannot open ends the search. |

## Accepted

- A page's `parentId` still names a parent the caller cannot open, and
  `hasChildren` counts children the caller cannot open. An id opens nothing:
  every route answers 404 for it.
- A create that replays a client id answers `page_id_taken` for an id that
  already exists, which works as an existence oracle on a guessed id.

## Checked and found sound

The rule itself: the restriction cut, the workspace cap, `usr_` grants
counting only for members, email grants only for people, failing closed on
truncation or cycles, the agent cap and root checks, and `CHAIN_SQL`'s org
fence. Every pages-worker handler listed under Scope. The FTS builder
(phrases quoted, `{title body}:` scoping, the server's organization token).
Uniform 404 bodies. mcp-worker never forwards an email. sync-worker issues
tickets through `/access` and re-checks rooms after grant changes.

## Not covered

meetings-worker beyond its `canReadPage` calls, inbox `PATCH`, room broadcast
internals, and whether a Yjs merge can create or move child pages.

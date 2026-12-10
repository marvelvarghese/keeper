# Epic: keeper-core (KP)

**Notion keeps your notes on its servers under its licence, and the two
open-source alternatives worth the name, AFFiNE and AppFlowy, are built around
their own desktop apps and their own servers. This epic builds Keeper: an
open-source workspace of pages and databases that runs entirely on Cloudflare,
where an MCP server is part of the product from the second milestone. The idea
that makes it work is that every page is one Yjs document from the first day,
and both the browser editor and the MCP tools write through the same merge, so
an agent's edit lands inside a page a person is typing in without overwriting
them.**

Keeper is for a small team, or one person, who wants Notion's way of working
(nested pages, blocks, databases with views, sharing) and wants their agents to
read and write the same workspace with the same permissions. When this epic
ships they can write and organise pages, build databases, work on a page
together live, share or publish it, search everything, import from Notion, and
connect Claude or any MCP client by pasting one URL.

It is not Notion at full parity. `design.md` §6 is the parity map: every Notion
feature, and whether it is in this epic, in a named later epic, or not planned.

## Status

| Field | Value |
|-------|-------|
| Status | In progress: KP0 shipped, KP1 mostly shipped (see `IMPLEMENTATION-STATUS.md`); KP2–KP6 continue as their own epics |
| Cluster | **KP** (KP0–KP6) |
| Owner(s) | `apps/pages-worker` (pages, blocks, databases, grants) · `apps/sync-worker` (the live room) · `apps/mcp-worker` (the agent door) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (the surface) |
| Builds on | `cirrus-baseline baseline-v29` — identity, membership (workspace, members, invites, roles), notifications, events, webhooks, policy |
| Changes | Adds three workers and one R2 bucket, and replaces the baseline console's UI with the Keeper app: sign-in, home, sidebar, editor, settings. The baseline's twelve workers keep their routes. |
| Decisions locked | (1) A page is a Yjs document; the block rows in D1 are a projection of it, never the source. (2) The editor is BlockNote; AFFiNE and AppFlowy are references for features and feel, not code. (3) MCP is milestone two, and every later milestone ships its tools with its screens. (4) Web only in this epic: no offline mode, no desktop or phone app. (5) The baseline console UI is removed, not extended: one app, one look. (6) An agent connection has a scope (read or write, whole workspace or one page tree) and every agent write is a restorable version. |
| Gate | KP1 is the first user-visible change. Nothing in this epic is invisible plumbing on its own. |
| Shipped as | |

Since 2026-12-10 each later milestone is its own epic: keeper-files (KF)
finishes KP1, then keeper-mcp (KM), keeper-collab (KC), keeper-databases
(KD), keeper-sharing (KS) and keeper-release (KR), followed by the later
parity epics. The roadmap and the order to run them in is
`specs/epics/README.md`; the as-built state and how work lands is
`docs/keeper/STATE.md`.

## Read order

1. `design.md` — the resource, the routes, the surfaces, the parity map, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `parity-check.md` — the feature-by-feature ledger against Notion, verified on prod per milestone
5. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KP0 — the spec | this doc set | merged, and attached to the epic in Orunbase |
| KP1 — the app, pages and the block editor | new UI with sign-in, home and settings; page tree, block editor, images, favourites, trash | a new person signs up on prod, writes nested pages and finds them after reload |
| KP2 — the MCP server | OAuth and tokens, ten tools, agent edits as versions | Claude creates and edits a page the member watches appear |
| KP3 — live collaboration, history and comments | one room per page, cursors, version restore, block comments, mentions | two browsers type in one page; a member restores a version |
| KP4 — databases | properties, rows as pages, table, board, list and calendar views, filters | a task database works in four views; an agent queries it |
| KP5 — sharing and search | page grants, guests, publish to web, full-text search, backlinks | a guest sees one page only; a published page opens signed out |
| KP6 — import, export, open source | Notion and Markdown import, export, templates, licence, self-host guide | a 50-page Notion export imports; the repository is public |

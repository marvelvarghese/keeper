# Epic: keeper-collab (KC)

**Today two people on one page each save over HTTP every second and pull every
ten, so they see each other's typing ten seconds late, never see each other's
cursors, cannot look back at yesterday's page, and cannot talk about a block.
This epic puts one Durable Object room per page in a new `apps/sync-worker`,
speaking the Yjs sync and awareness protocols over hibernating WebSockets, and
keeps `pages-worker` the only writer: the room flushes each person's edits
through the same merge, under that person's name, and `pages-worker` tells
the room about every write that did not come from it, so an agent's edit
appears live. History, comments, mentions and an inbox are built on what
already exists: versions are in `kp_page_versions`, and the inbox is Keeper's
own table because the baseline's notifications are email only.**

When this ships two people type in one page and see each other's cursors, an
agent's edit lands while they watch, a member opens a page's history and
restores yesterday's version, comments on a block and resolves the thread,
mentions a colleague who finds it in their Inbox and their email, and an agent
does the same over MCP.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KC** (KC1–KC4) |
| Owner(s) | `apps/sync-worker` (the room, new) · `apps/pages-worker` (versions, comments, mentions, inbox, the room hook) · `apps/api-edge` (the WebSocket passage) · `apps/notifications-worker` (two templates) · `apps/mcp-worker` (five tools) · `packages/blocks` (the mention type) · `packages/contracts` + `packages/sdk` · `apps/web-console-next` |
| Builds on | keeper-core KP1 as built; keeper-files (KF) for `packages/blocks` and `pageLink`; keeper-mcp (KM) for the agent actor and tool plumbing |
| Changes | Adds `sync-worker` with a `PageRoom` Durable Object, a ticketed WebSocket path through the edge, migrations for comments, mentions and the inbox, history and comment surfaces, two email templates, and five MCP tools. |
| Decisions locked | (1) `pages-worker` stays the only writer; the room persists through it per person. (2) Browsers authenticate the socket with a short-lived single-use ticket, never the session token in a URL. (3) The upgrade path at the edge returns the downstream `Response` untouched. (4) Comments anchor to blocks, not text ranges. (5) The inbox is `kp_inbox_items` in `pages-worker`. (6) HTTP autosave stays as the fallback. |
| Gate | KC1 is the first visible change (live typing and cursors). |
| Shipped as | |

## Read order

1. `design.md` — the room, the ticket and the edge, history, comments, mentions, the inbox, the tools
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KC1 — the live room | `sync-worker`, tickets, the WebSocket path through the edge, the room in the app, presence and cursors | two browsers type together within a second; blocked sockets fall back to HTTP |
| KC2 — history | version routes; history panel with preview and restore | a member restores yesterday's version, and can undo the restore |
| KC3 — comments and mentions | `kp_comments`, threads in the page, `@` for people and pages, `kp_mentions` | a thread on a block is replied to and resolved |
| KC4 — inbox, email and agent tools | `kp_inbox_items`, the Inbox, mention emails, five MCP tools, close-out | a mention reaches the Inbox and email; rows 18–21 verified |

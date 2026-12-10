# Epic: keeper-blocks (KB)

**Keeper's editor has BlockNote's default blocks and nothing Notion people
reach for next: columns, a table of contents, equations, a block shown on
several pages at once, embedded videos and designs, buttons, and dates that
remind you. Adding a block to the browser alone is a trap in this codebase: the
server reads every page through BlockNote's server editor, and a node its
schema does not know is dropped from the projection and deleted from any
document it is handed (`apps/pages-worker/src/doc/editor.ts`). This epic first
makes one schema module that both sides import, with a test that they match
and a version guard so an older tab cannot delete a newer block, then adds
each block through it.**

This is for anyone writing real documents in Keeper: specs with a table of
contents and two-column layouts, notes with maths, a "how we work" section
synced into several team pages, a page with the design file embedded, a
weekly page with a "new entry" button, and a deadline that pings its author.
When it ships each of those is a slash-menu item that survives reload, shows
up in search and in `get_page`, and renders on a published page.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KB** (KB1–KB3) |
| Owner(s) | `packages/blocks` (the shared block schema) · `apps/pages-worker` (server schema, synced documents, embed resolve, reminders and the scheduler) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (the blocks, CSP) |
| Builds on | keeper-core KP1 as built · keeper-files (KF) for any block it registered first · keeper-collab (KC) for the room and the inbox · keeper-databases (KD) for "add a row" · keeper-sharing (KS) for access to synced content |
| Changes | Adds one package, three tables, one Durable Object class in pages-worker, eight block or inline types, a content security policy on the app. Stored documents are untouched; new blocks are new node types. |
| Decisions locked | (1) Every block and inline type is declared once in `packages/blocks`; the app adds React renders, `editor.ts` builds the server editor from the same declarations, and a test fails when the two differ. (2) A document records the schema version that wrote it; an app older than that opens the page read-only. (3) Columns use `@blocknote/xl-multi-column` under GPL-3.0, compatible with Keeper's AGPL-3.0 (KP-E); no other `xl-` package is used. (4) A synced block's content is its own Yjs document in `kp_page_docs`, merged by the same `mergeUpdate`. (5) Embeds are built from an allow-list of URL patterns into sandboxed iframes; provider HTML is never inserted. (6) Reminders are derived from the document on merge and fired by a per-workspace Durable Object alarm, not a cron. |
| Gate | KB1's first task is invisible (the schema); every later task is a visible block. |
| Shipped as | |

## Read order

1. `design.md` — the schema module, each block, tables, routes, CSP, what is out
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KB1 — one schema, columns and equations | `packages/blocks`, the schema-version guard, columns, table of contents, block and inline equations | a two-column page with a contents block and maths survives reload and reads back over MCP; an old tab goes read-only |
| KB2 — synced blocks and embeds | synced documents, references, allow-listed embeds, the app's CSP | one edit shows on three pages; only allow-listed hosts frame |
| KB3 — buttons and reminders | button block with actions, date mentions, reminders, the per-workspace scheduler | a button adds a database row; a reminder reaches the inbox and email on time |

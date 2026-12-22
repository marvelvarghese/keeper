# keeper-collab (KC) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KC1 — the live room | KC-1, KC-2, KC-3 merged; the two-browser check on stage is still to do | #108, #109, #110 |
| KC2 — history | KC-4, KC-5 merged; the restore-and-back check on stage is still to do | #111, #112 |
| KC3 — comments and mentions | KC-6, KC-7, KC-8 merged; the two-member check on stage is still to do | #113, #114, #115 |
| KC4 — inbox, email and agent tools | KC-9, KC-10 merged; KC-11 (MCP tools) in review; KC-12 waits on the stage checks and prod sign-in | #116, #117 |

## KC-1 — as built

- `apps/sync-worker`: `PageRoom` (`src/room.ts`), one per page, SQLite-backed
  in dev, stage and prod, bound to pages-worker. Nothing binds to the worker
  yet; it answers `GET /health`. The room takes `GET /socket` with the
  `x-room-*` headers the worker will set after checking a ticket (KC-2).
- `tests/sync-worker` (profile `verify`): 16 tests — two clients syncing and
  typing, an update stored before it is relayed, per-person merged saves
  marked `x-keeper-origin: room`, awareness relayed and cleared, read-only
  sockets told once, 404 → 4403, backoff, the last close saving at once, and
  a restart that keeps pending updates.

## KC-2 — as built

- sync-worker: `POST …/room-ticket`, `GET …/room?ticket=`, `POST
  /internal/rooms/{org}/{page}/apply` (`src/router.ts`, `src/ticket.ts`);
  the room keeps each ticket's nonce until it expires; agent presence for 5 s.
- pages-worker: `GET …/pages/{id}/access`; `MergeOptions.onApplied` tells the
  doc and block routes what a merge changed, and `src/room-broadcast.ts`
  posts it to the room unless the request came from one.
- api-edge: `src/room-facade.ts`; families `pages_room` (60/min per token) and
  `pages_room_socket` (120/min per IP, durable).
- contracts `PageAccessResponse`, `CreateRoomTicketRequest`,
  `RoomTicketResponse`, `ROOM_CLOSE_CODES`; SDK `pages.createRoomTicket`.

### KC-2 — the independent review

Asked of a fresh reviewer with the diff (not the reasoning), as the contract
requires. Nothing high or medium; four low findings, each fixed in #109 with a
test that fails without the fix:

1. Anyone who knew an org's public id could fill the upgrade route's org
   bucket from a few dozen IPs before any ticket was checked, starving the
   org's members. `pages_room_socket` now has no org bucket
   (`NO_ORG_BUCKET_FAMILIES`), only the per-IP one.
2. The secret's pre-deploy step treated a failed `wrangler secret list` as
   "absent" and overwrote the key, wrote prod's secret during a stage deploy,
   and shared the key with `runtimeSecrets`. It now stops on a failed list,
   touches only `ORUN_ENVIRONMENT`, and is the key's one owner.
3. The edge read the ticket body unbounded; it now reads at most 4 KiB, as a
   stream, and answers 413.
4. An agent's awareness entry showed its connection id, and any socket could
   send entries for the agent's client id to hide or rename it. The id is
   gone from the state, and such entries are dropped.

The reviewer's unconfirmed note (could an agent token get a write ticket?) does
not apply: agent tokens (`kpa_…`) are resolved by mcp-worker through
pages-worker, never by identity-worker, so the edge's `resolveActor` refuses
them.

## KC-3 — as built

- `lib/room-sync.ts` (`RoomSync`): ticket → socket → y-protocols sync and
  awareness; a fresh ticket per reconnect (1 s, 2 s, 4 s … 30 s); falls back
  on no ticket, no open in 5 s, or three drops within a minute; ends on 4403,
  4409, 4422. `presentPeople`, `presenceColour` (eight colours), `initials`.
- `DocSync.setRoomLive`: while the room is live, no pulls and HTTP saves only
  every 60 s (`ROOM_BACKSTOP_MS`), a backstop that keeps acknowledging the
  device's copy (KN-2); when it is not, what is queued goes at once.
- `use-doc-sync.ts` runs the room beside the HTTP loop and retries it 60 s
  after a fallback (or at once on `online`); the status line reads Saved while
  the room is live.
- `page-editor.tsx`: one `Awareness` per document passed to BlockNote
  (`collaboration.provider`), the person's colour, `keeper.userId` in
  awareness; `presence-bar.tsx` in the top bar's actions: up to five circles
  and "+n", an agent with a bot glyph.

## KC-4 — as built

- pages-worker `GET …/versions`, `GET …/versions/{ver}`, `POST
  …/versions/{ver}/restore` (`src/handlers/versions.ts`); `restoreVersion` in
  `doc/merge.ts`; `MergeOptions.versionReason: "restore"`. The repository's
  `listPageVersions` takes a `(created_at, id)` cursor; `getPageVersion` is new.
- api-edge forwards the three routes (family `pages`); SDK
  `pages.listVersions`, `getVersion`, `restoreVersion`; contracts
  `PublicPageVersion` and the three responses, error `version_not_found`.
- The state kept before a restore is stored with reason `autosave` and the
  actor who last wrote the page (the agent rule's before-state), and is
  skipped when it equals the newest version.

## KC-5 — as built

- `lib/history.ts`: versions grouped by the viewer's day (Today, Yesterday, a
  date), the time, who (member name, agent connection name, "A former
  member", "An agent"), and "Restored" / "Enhance" notes.
- `components/pages/history-panel.tsx`: a History button (clock) in the top
  bar's actions opens a 320px right panel on the sidebar background, full
  screen under 768px; 50 versions at a time with "Older versions"; Escape and
  a close button.
- `components/editor/version-preview.tsx`: the version read-only with the
  app's schema, over a document of its own; the editor stays mounted (hidden)
  under it, so the live room and unsent edits stay. The banner reads
  "Viewing 14:02 · Restore · Close"; Restore asks "Restore this version? The
  current page is kept in history." and then closes the panel and pulls.

## KC-6 — as built

- Migration `330_pages_comments` (`kp_comments`), `@saas/db/pages`
  `createCommentsRepository`; policy action `page.comment` for owner, admin,
  builder and viewer; pages-worker `src/handlers/comments.ts`; edge routes;
  SDK `listComments`, `addComment`, `editComment`, `resolveComment`,
  `deleteComment`; contracts `PublicComment`, `PublicCommentThread`, error
  `comment_not_found`.

### KC-6 — the independent review

Nothing high. Fixed in #113, each with a test:
1. (medium) The list was capped at 2000 comments oldest thread first, so one
   person posting replies to the oldest thread hid every newer thread from
   everyone. Lists now take up to 200 threads and the first 100 comments of
   each, with `commentCount`, `threadCount` and `truncated`; a thread takes
   at most 500 comments (409 `thread_full`).
2. Deleting someone's comment left no record: `comment.deleted` and an
   audit entry are written, ids only.
3. Comments on a page in the trash could still be deleted; now 409.
4. A block id was any 1–128 characters; it is now the editor's kind
   (`[A-Za-z0-9_-]`).
Noted, not changed: any commenter can resolve or reopen any thread (design
§5), and mentions in bodies are checked against membership in KC-9.

## KC-7 — as built

- The block menu (BlockNote's drag handle menu, rebuilt with its own items
  plus `CommentMenuItem`) has Comment; a block with open threads shows a
  faint count in its right margin (`CommentMargin`, measured on every editor
  change and resize); the popover (`ThreadPopover`, a bottom sheet under
  768px) shows the block's open threads, a reply field (⌘/Ctrl+Enter sends)
  and Resolve / Reopen, and a new-comment field.
- A Comments button in the top bar opens `CommentsPanel`: open threads in
  document order, those on deleted blocks last and marked; a Resolved toggle;
  "Show in page" scrolls to the block and opens its popover.
- `lib/comments.ts` (counts, order, mention rendering), `lib/use-comments.ts`
  (one query per page, refreshed every 30 s and on focus).

## KC-8 — as built

- `@saas/blocks`: the `mention` inline type (`{ userId }`, no content) in
  the declaration and both editors; `BLOCKS_SCHEMA_VERSION` 2, pinned by
  `fixtures/schema-shape-v2.json`.
- The projection records each block's mentioned people (`props.mentions`)
  beside its page links; migration `340_pages_mentions` (`kp_mentions`) is
  rebuilt from them in the merge's batch, and a purge deletes a page's
  mentions and comments with it.
- `@` in the editor offers members, then pages by title (SDK
  `pages.searchTitles`); a person is "@Name" in the accent colour. `@` in a
  comment field (`MentionTextarea`) writes `@[usr_…]` / `@[pg_…]`.

## KC-9 — as built

- Migration `350_pages_inbox` (`kp_inbox_items`), `@saas/db/pages`
  `createInboxRepository`; a purge deletes a page's items.
- Page mentions: the merge finds the (block, person) pairs that
  `kp_mentions` does not hold yet, asks the policy engine which of those
  people may read the page (never the actor; at most 50 a merge), and the
  batch writes their items — again only where the pair is new against the
  stored mentions, and not already an item of the last 24 hours — before it
  rebuilds `kp_mentions`. Every doc write and a restore pass the check; a
  room's flushes are doc writes, so live edits notify too.
- Comments: people mentioned (`comment`) and the thread's earlier
  participants on a reply (`reply`), one item each, never the actor or anyone
  who cannot read the page.
- Routes `GET /inbox?filter=`, `PATCH /inbox/{inb}`, `POST /inbox/read-all`
  (pages-worker, at the edge, SDK `listInbox`, `updateInboxItem`,
  `readAllInbox`); an agent has no inbox (404).
- The app: Inbox in the sidebar with the unread count; a panel beside the
  sidebar (full screen on a phone) with Unread, All and Archived; choosing an
  item opens the page at `#block-…` (or `#thread-…`, which opens its
  thread), flashes the block, and marks it read.

### KC-9 — the independent review

Nothing high. Fixed in #116 with tests: (medium) the cap of 50 counted
people, not items, and the day's dedupe was per block, so pasting a thousand
blocks that mention someone made a thousand items; now one item per person
per merge and per page per day. (low) Recipient checks are capped at 50
before any is asked; items on pages in the trash leave the list and the
count; an agent no longer notifies the person it acts for. Noted, unchanged:
each comment that mentions someone is an item (as notifications go); editing
a comment to add a mention does not notify; a restore that brings mentions
back notifies after the day's window.

## KC-11 — as built

- mcp-worker tools `list_versions`, `list_comments` (read) and
  `restore_version`, `add_comment`, `resolve_comment` (write, idempotency
  keys) over pages-worker's routes, so scope, access and confinement are
  pages-worker's; comment threads come back inside a `keeper-comments`
  envelope, whose tag is escaped inside every envelope.

## KC-10 — as built

- notifications-worker templates `page.mentioned` and `comment.created`
  (who, page, the words, a button to the block; escaped, one-line subjects,
  http(s) links only); `pages-worker` is an allowed notifications actor and
  identity users-lookup caller, and binds both workers (`APP_ORIGIN` per
  environment for links).
- The merge batch returns the mention items it really wrote; each item —
  from a page or a comment — enqueues one email keyed `<template>:<item id>`,
  after the answer (`waitUntil`), so a failed lookup or send never fails the
  write. Links read the workspace's slug from membership-worker as the actor.

## KC-13 — as built (asked for on 2026-12-22)

- History no longer keeps a version at most every ten minutes. Every save
  counts: while a person types, each save (every second or two, from the
  room or the HTTP fallback) moves their newest autosave checkpoint forward
  to the new state and time. After 30 seconds without a save from them
  (`PAGE_VERSION_PAUSE_MS`), the next save starts a new checkpoint. So the
  history holds one checkpoint per stretch of writing, at its last save.
  Someone else's write in between starts a new one.
- Cmd-S (Ctrl-S) in the editor sends the whole document with
  `checkpoint: true`; the merge writes a `manual` checkpoint unless the
  newest version already holds that state. The history panel marks it
  "Saved".
- Agents, Enhance and restores still write their versions as before.
  Retention stays at 100 versions a page.

## Departures from the design

- **KC-1: pending updates are storage keys, not a SQL table.** Each is a
  `p:<seq>` key (`{ userId, update, at }`) in the object's storage, read in
  order with `list({ prefix })`, instead of `pending(user_id, update_b64,
  at)` through `ctx.storage.sql`. Same durability on a SQLite-backed object;
  the fake storage in the tests stays a map.
- **KC-1: who wrote is kept in storage too** (`actor:<usr>`: email, editor
  schema version), so a flush after every socket closed can still be made as
  that person. The design's attachment `{ userId, name, colour, canWrite,
  awarenessClientIds }` carries no colour: colours are the app's (KC-3).
- **KC-1: a save sends the room's state vector**, and what pages-worker
  answers it lacked (another writer's edits) is applied and sent to every
  socket. This brings outside writes into an open room every flush before
  KC-2's broadcast exists.
- **KC-1: no 512 KiB chunking of sync step 2.** A page near the 1 MiB
  document limit cannot be joined; the app falls back to HTTP (KC-3).
- **KC-2: the edge checks the Origin, not sync-worker.** The edge has the
  app's origins (`isAllowedOrigin`, the same list CORS uses); sync-worker is
  reached only through the edge's binding, so checking there is the one
  place the list lives.
- **KC-2: the ticket carries the app's schema version (`sv`) and email, not a
  name.** The room's flushes need both; people's names are the app's (it has
  the members list), so the ticket and the room carry none.
- **KC-2: the ticket answer also says `write`**, so the app can open a
  read-only editor without waiting to be told by the room.
- **KC-2: an outside write is relayed whole**, even when the room's copy had
  it already: a room that woke loaded it from the store, but its sockets had
  not seen it.
- **KC-2: a seeded document is not broadcast** (`ensureSeeded` writes without
  the merge hook); a page is seeded when it is made, before anyone can be in
  its room.
- **KC-3: the HTTP loop keeps running beside the room**, as a one-minute
  backstop instead of stopping: the device's offline copy (KN-2) is
  acknowledged only by an HTTP answer, and a save of what the room already
  stored merges to nothing.
- **KC-3: only someone who may edit joins the room.** The sync hook runs only
  for an editable page, so a viewer sees others' edits on reload, as before,
  and is not in the presence bar. A viewer's live view is left for later.
- **KC-1: more close codes than 4403**: 4409 `schema_too_new`, 4422 edits
  refused for good (413, 422), 4400 an unreadable frame, 1011 the document
  could not be loaded.

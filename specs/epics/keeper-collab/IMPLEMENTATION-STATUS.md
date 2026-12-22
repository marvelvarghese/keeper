# keeper-collab (KC) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KC1 — the live room | KC-1 merged (sync-worker, the PageRoom Durable Object); KC-2 in review (tickets, the edge passage, the broadcast) | #108 |
| KC2 — history | KC-4 in review (list, read, restore through the edge and the SDK) | |
| KC3 — comments and mentions | | |
| KC4 — inbox, email and agent tools | | |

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
- **KC-1: more close codes than 4403**: 4409 `schema_too_new`, 4422 edits
  refused for good (413, 422), 4400 an unreadable frame, 1011 the document
  could not be loaded.

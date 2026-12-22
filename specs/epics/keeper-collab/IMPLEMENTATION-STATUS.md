# keeper-collab (KC) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KC1 — the live room | KC-1 in review (sync-worker, the PageRoom Durable Object) | |
| KC2 — history | | |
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
- **KC-1: more close codes than 4403**: 4409 `schema_too_new`, 4422 edits
  refused for good (413, 422), 4400 an unreadable frame, 1011 the document
  could not be loaded.

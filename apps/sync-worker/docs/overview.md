# sync-worker

Cloudflare Worker for the live room — one `PageRoom` Durable Object per page relays Yjs sync and awareness and saves each person's edits through pages-worker.

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable (`workers_dev: false`). From KC-2, `api-edge` reaches it over a `SYNC_WORKER` service binding: the room ticket route and the WebSocket upgrade (`specs/epics/keeper-collab/design.md` §2). Until then nothing binds to it and it answers only `GET /health`.

## What it owns

No table. The room's own Durable Object storage holds, per page: which page it is (`meta`), who has written (`actor:<usr>`: id, email, editor schema version), and every update not yet saved (`p:<seq>`). Documents, versions and access all stay pages-worker's: the room loads the document as the person whose socket woke it, and saves each person's edits through pages-worker's merge route as that person.

## Routes

| Method and path | What it does |
|---|---|
| `GET /health` | Whether `PAGE_ROOM` and `PAGES_WORKER` are bound |

The room itself (`PageRoom.fetch`) takes one request, `GET /socket` with `Upgrade: websocket` and the `x-room-*` headers (`ROOM_HEADERS` in `src/room.ts`) that the worker sets after checking a ticket (KC-2).

## Bindings

- `PAGE_ROOM` — the `PageRoom` Durable Object namespace (SQLite-backed, migration tag `v1`), in every environment.
- `PAGES_WORKER` — pages-worker (stage, prod).

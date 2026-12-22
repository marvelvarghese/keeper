# sync-worker

Cloudflare Worker for the live room — one `PageRoom` Durable Object per page relays Yjs sync and awareness and saves each person's edits through pages-worker.

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable (`workers_dev: false`). `api-edge` reaches it over a `SYNC_WORKER` service binding for the room ticket and the WebSocket upgrade, and `pages-worker` over its own `SYNC_WORKER` binding to push writes made outside a room (KC-2, `specs/epics/keeper-collab/design.md` §2).

## What it owns

No table. The room's own Durable Object storage holds, per page: which page it is (`meta`), who has written (`actor:<usr>`: id, email, editor schema version), and every update not yet saved (`p:<seq>`). Documents, versions and access all stay pages-worker's: the room loads the document as the person whose socket woke it, and saves each person's edits through pages-worker's merge route as that person.

## Routes

| Method and path | What it does |
|---|---|
| `POST /v1/organizations/{org}/pages/{id}/room-ticket` | From api-edge, with the `x-actor-*` headers; body `{ schemaVersion? }`. Asks pages-worker `GET …/access` as the person (404 → 404; agents and service principals → 404), then answers `{ ticket, url, expiresAt, write }`: a 60-second, single-use HMAC ticket (`src/ticket.ts`) |
| `GET /v1/organizations/{org}/pages/{id}/room?ticket=` | From api-edge, the WebSocket upgrade passed whole. Checks the signature, the expiry, and that the ticket's page is the path's (else 401, the same answer for every refusal), strips any `x-room-*` and `x-actor-*` header the caller sent, and hands the upgrade to the page's room with who the person is from the ticket. The room refuses a second use of the ticket's nonce (401) |
| `POST /internal/rooms/{org}/{page}/apply` | From pages-worker: `{ update, writer }` for a write not made by the room. The room applies and relays it if anyone is in it (waking and loading if it must), else ignores it; an agent writer shows in awareness for 5 seconds |
| `GET /health` | Whether `PAGE_ROOM`, `PAGES_WORKER` and `ROOM_TICKET_SECRET` are set |

The room itself (`PageRoom.fetch`) takes `GET /socket` with `Upgrade: websocket` and the `x-room-*` headers (`ROOM_HEADERS` in `src/room.ts`), and `POST /apply`.

## Bindings

- `PAGE_ROOM` — the `PageRoom` Durable Object namespace (SQLite-backed, migration tag `v1`), in every environment.
- `PAGES_WORKER` — pages-worker (stage, prod).
- `ROOM_TICKET_SECRET` — a runtime secret that signs tickets. Its one owner is the pre-deploy step: it generates the secret in the environment being deployed when the Worker has none, and stops the deploy if it cannot list the Worker's secrets rather than overwrite one.

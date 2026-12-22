# sync-worker — architecture

The design is `specs/epics/keeper-collab/design.md` §1; this page records how
it is built.

## Tickets and the passage (KC-2)

The app asks `POST …/room-ticket` through the edge (an ordinary bearer
request). sync-worker asks pages-worker `GET …/access` as the person and
signs `{ v, sub, email, org, page, write, sv, exp, nonce }` with
`ROOM_TICKET_SECRET` (HMAC-SHA256, base64url): 60 seconds, 128-bit nonce. The
app then opens `GET …/room?ticket=` from its own origin. The edge checks the
Origin and the per-IP rate and passes the upgrade whole; sync-worker checks
the signature (`crypto.subtle.verify`), the shape, the expiry and the page,
replaces every identity header with the ticket's, and hands it to the room,
which keeps the nonce until the ticket expires and refuses it a second time.

Write access is fixed when the ticket is made. Someone who loses edit access
while their socket is open keeps a writable socket until it closes, but each
flush is authorized as them by pages-worker, so their edits are refused (404 →
4403) and dropped.

## The room

`PageRoom` (`src/room.ts`), one per page, named `roomName(org, page)` from the
public ids. Sockets are accepted with the hibernation API
(`ctx.acceptWebSocket`, tagged with the person's `usr_` id); each socket's
attachment holds who it is, whether it may write, whether it was told it is
read-only, and the awareness client ids it announced with their clocks. The
object runs no timer: the storage alarm is its only clock, so with no sockets
and nothing pending it holds nothing and is evicted.

The `Y.Doc` in memory is a cache. The first socket in, or the first message
after a wake, loads it from pages-worker (`GET …/pages/{id}/doc` as that
person) and applies the pending updates over it (`room.loaded` in the logs).

## The protocol

y-protocols frames, as y-websocket speaks them (`src/protocol.ts`):

| First byte | Frame |
|---|---|
| 0 | sync: step 1, step 2, update (`y-protocols/sync`) |
| 1 | awareness update (`y-protocols/awareness`) |
| 2 | auth: `[2, 0, "read-only"]`, sent once to a read-only socket whose frame carried an update |

On join the room sends its sync step 1 and the awareness states it knows. A
read-only socket's step 2 and updates are dropped. The room keeps no
`Awareness` instance (it runs a timer): it relays awareness frames unchanged,
remembers the last entry per client for later joiners, and on a socket's
close sends each of its client ids with state `null`.

Close codes: 4403 the person can no longer open the page; 4409 the page was
written by a newer editor (`schema_too_new`); 4422 pages-worker refused the
edits for good (413, 422); 4400 a frame the room cannot read; 1011 the
document could not be loaded.

## Saving

An update from a writer is applied to the room's document; what it changed is
appended to storage (`p:<seq>`), and only then relayed to the other sockets.
If no alarm is set, one is set two seconds out. The alarm groups the pending
updates by person, merges each person's (`Y.mergeUpdates`), and posts them to
`POST …/pages/{id}/doc` with that person's `x-actor-*` headers,
`x-keeper-origin: room`, their editor schema version, and the room's state
vector. On 200 the rows are deleted and anything pages-worker had that the
room lacked (another writer's edits) is applied and sent to every socket.

| pages-worker answers | The room |
|---|---|
| 200 | deletes the rows |
| 404 | deletes that person's rows, closes their sockets 4403 |
| 409 `schema_too_new` | deletes the rows, closes 4409 |
| other 4xx but 409 and 429 | deletes the rows, closes 4422 |
| 5xx, 429, 409 `conflict`, no answer | keeps the rows, re-arms the alarm: 4 s, 8 s … 60 s |

The last socket's close saves at once.

## Writes made elsewhere (KC-2)

pages-worker posts every merge that changed a document and did not come from
a room (`x-keeper-origin: room`) to `POST /internal/rooms/{org}/{page}/apply`,
fire and forget, with the writer. If no socket is open the room ignores it.
Otherwise it loads its document if it must (as someone in the room), applies
the update, and relays it whole to every socket (a woken room loaded it
already, but its sockets have not seen it). An agent writer gets an
awareness entry — `{ user: { name, color: "#6b7280", agent: true } }`,
client id a hash of the connection id (the id itself is not shown) — removed
by the alarm five seconds later. A socket's awareness frames naming that
client id are dropped, so nobody in the room can hide or rename the agent.

## Known limits

- A document's sync step 2 is one frame. A Durable Object WebSocket message
  is at most 1 MiB and a page document may be 1 MiB, so a page at the limit
  cannot be joined; the app falls back to HTTP saves (KC-3). The design's
  512 KiB chunking is not built.
- A person dropped by a 404 keeps their edits in the room's copy of the
  document and in the copies of the people who received them; they are never
  saved as anyone, but a client that reconnects resends its whole state.

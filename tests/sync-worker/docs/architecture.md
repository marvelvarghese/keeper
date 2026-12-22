# sync-worker-tests — architecture

One suite, `src/room.test.ts`. `FakeState` gives the room `acceptWebSocket`,
`getWebSockets` and a storage with `get`, `put`, `delete`, `list` and the
alarm. `FakePages` holds the page's `Y.Doc` and answers `GET` and `POST
…/doc` as the actor in the headers, recording each save, with switches for a
404 per person and a failing status. A `Client` is a browser tab: its own
`Y.Doc`, the room's end of its socket, and a `pump()` that applies what the
room sent and sends the replies. `world.restart()` makes a new `PageRoom` over
the same storage and sockets — an eviction and a wake.

# keeper-collab — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KC-<n>-<slug>` branch with the `Orun-Task: KC-<n>` trailer, following
`docs/keeper/STATE.md` §5. Tasks that change who may read or write (tickets,
the edge passage, comments, the inbox, the tools) get an independent review
before merge.

## KC1 — the live room

The room first, then the passage through the edge and the broadcast from
`pages-worker`, then the app on top. Until KC-3 the app still saves over HTTP,
so nothing changes for a member before the room is proven.

**Done when**
- `sync-worker` deploys internal on stage and prod with the `PageRoom` namespace, and its suite runs in CI under `profile: verify`
- a ticket is refused when expired, reused, for another page, or signed wrongly
- the edge passes the 101 response untouched, and a socket opens from the stage app's origin and not from another
- two browsers on stage see each other's named cursors and typing within a second; each person's edits are versions under their own name
- blocking WebSockets in the browser falls back to HTTP saves; unblocking returns to the room with nothing lost
- an agent's `append_blocks` appears in an open page with the agent in the presence bar
- `wrangler tail` shows an idle room hibernating and reloading on the next message

**Tasks**
- KC-1: `apps/sync-worker` with the `PageRoom` Durable Object: hibernating sockets, Yjs sync and awareness, per-person flush through `pages-worker`
- KC-2: room tickets, the WebSocket passage through the edge, and `pages-worker` broadcasting outside writes to the room
- KC-3: the app on the room, with HTTP fallback, presence and named cursors

## KC2 — history

**Done when**
- versions list newest first with who and why, an agent's under its connection name
- a version previews read-only in the page, with the current page untouched
- restore makes the page that version, writes a restore version, keeps the state before it, and reaches open rooms live
- history works at 375px and by keyboard

**Tasks**
- KC-4: version list, read and restore in `pages-worker`, at the edge and in the SDK
- KC-5: the history panel, preview and restore in the app

## KC3 — comments and mentions

**Done when**
- a member comments on a block, another replies, the thread resolves and reopens, and a viewer can comment but not edit the page
- open threads show on their blocks and in the comments panel; a thread on a deleted block is still listed
- `@` in a page and in a comment offers members and pages; a person mention survives reload and has a `kp_mentions` row
- the server schema knows `mention`, proven by a projection test

**Tasks**
- KC-6: `kp_comments` and the comment routes in `pages-worker`, at the edge and in the SDK
- KC-7: comments in the page: block margin, thread popover, the comments panel
- KC-8: mentions of people and pages: the `mention` type, the `@` menu, and `kp_mentions` built by the merge

## KC4 — inbox, email and agent tools

**Done when**
- a mention in a page or a comment, and a reply in a thread, each make one inbox item for the right people and none for the actor
- the sidebar Inbox shows unread items; opening one lands on the block and marks it read
- each new item enqueues one email with the `page.mentioned` or `comment.created` template (seen on stage as a debug delivery)
- the five tools work from Claude on stage, scope-checked like the rest, with comment text in the envelope
- parity rows 18–21 verified on prod; keeper-core reads KP3 shipped

**Tasks**
- KC-9: `kp_inbox_items`, written by mentions, comments and replies; the inbox routes; the sidebar Inbox
- KC-10: email for mentions and replies through notifications-worker templates
- KC-11: MCP tools for versions and comments
- KC-12: close-out: rows 18–21 verified on prod, keeper-core KP3 shipped

## Sequencing note

Depends on keeper-files (KF-4: `packages/blocks`, Keeper's server schema,
`pageLink`) and on keeper-mcp: KC-4's restore uses KM-2's before-state
version rule, KC-8's page search uses KM-3's title search, and KC-11 needs
`mcp-worker` (KM-6). KC-2's broadcast is most useful after KM-6, but does not
need it.

Inside the epic: KC-1 must deploy before KC-2 adds `SYNC_WORKER` bindings to
the edge and to `pages-worker` (a binding to a missing Worker fails the
deploy; the `pages-worker` ↔ `sync-worker` cycle is acknowledged in the config
test in KC-2). KC-3 needs KC-2. KC2 needs only KC1's broadcast for restores to
reach open rooms and can otherwise start beside it. KC-7 needs KC-6; KC-8
needs KF-4; KC-9 needs KC-6 and KC-8; KC-10 needs KC-9. KC-12 needs prod
sign-in (keeper-release's first task); until then it verifies on stage and
leaves the rows unticked with the reason.

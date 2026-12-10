# keeper-collab — design

## 0. What the as-built code forces

- **A WebSocket cannot pass the edge as written.** `applyCorsHeaders`
  (`apps/api-edge/src/cors.ts`) and `mergeRateLimitHeaders`
  (`src/rate-limit.ts`, called by `replayOrExecute`) both rebuild the answer as
  `new Response(response.body, {…})`, which drops `webSocket` from a 101. And
  every facade builds a fresh `Headers`, dropping `Upgrade` and
  `Sec-WebSocket-*`.
- **The edge authenticates only `Authorization: Bearer`** (`resolveActor`,
  `bearerToken`, the rate limiter's `deriveIdentityKey`). A browser cannot set
  that header on `new WebSocket(url)`.
- **Only `api-edge` is public**, so the room is reached through it and
  `sync-worker` keeps `workers_dev: false`.
- **The only Durable Object today** is api-edge's `RateLimiterDO`; nothing
  uses hibernation, alarms or WebSockets. Durable Objects need no extra
  Cloudflare token scope (`workers-deploy` already deploys one).
- **Versions exist.** `kp_page_versions` holds up to 100 snapshots per page
  (`PAGE_VERSION_RETENTION`), written by `mergeUpdate` on a ten-minute
  autosave rule and for every agent write, each holding the state **after**
  its write (keeper-mcp adds the before-state for agent writes). There is no
  route to read or restore them.
- **Notifications are email only** (`NotificationChannel = "email"`), with
  templates `auth.magic_link`, `invitation.created`, `invitation.accepted` in
  `apps/notifications-worker/src/templates/index.ts`; an unknown key fails the
  send. On stage `DEBUG_DELIVERY` sends nothing; on prod no email can be
  delivered until an `EMAIL_FROM_ADDRESS` domain is set (STATE.md §2).
- **People's names and emails live in identity-worker**, reached by
  `POST /v1/internal/identity/users/lookup` for allow-listed internal callers
  (`apps/identity-worker/src/handlers/users-lookup.ts`).
- **`page-editor.tsx` already passes `collaboration.user`** to BlockNote with
  a fixed colour and no awareness provider: cursors need only a provider.

## 1. The live room (`apps/sync-worker`)

A new Worker with one Durable Object class, `PageRoom`, one instance per page
(`idFromName("<org uuid>:<page uuid>")`), SQLite-backed
(`new_sqlite_classes: ["PageRoom"]`).

**Sockets.** `ctx.acceptWebSocket(ws)` (hibernation API). Each socket's
attachment (`serializeAttachment`) holds `{ userId, name, colour, canWrite,
awarenessClientIds }`, so it survives hibernation. Messages are y-protocols
frames: sync step 1/2 and update (`y-protocols/sync`), awareness
(`y-protocols/awareness`). Frames from a read-only socket that carry an update
are dropped and the socket is told once (`read-only` message).

**The document in memory.** On the first message after a cold start or a wake,
the room loads the document from `pages-worker` (`GET …/pages/{id}/doc` as the
socket's user) and applies any pending updates from its own storage. While
sockets are open it holds the `Y.Doc` in memory and relays every update to the
other sockets at once; that relay is what makes typing appear within a
second.

**Persistence, per person, through pages-worker.** Each update is appended to
the room's SQLite table `pending(user_id, update_b64, at)` before it is
relayed, and an alarm is set two seconds out if none is set. The alarm merges
each user's pending updates (`Y.mergeUpdates`) and posts each to
`POST …/pages/{id}/doc` over the `PAGES_WORKER` binding with that user's
`x-actor-*` headers and `x-keeper-origin: room`; on success it deletes those
rows. A 404 (the person lost access) drops their rows and closes their sockets
with code 4403; a 5xx or network failure re-arms the alarm with backoff. The
last socket's close flushes at once. So every edit is merged by `mergeUpdate`,
authorized at flush time, attributed to whoever typed it, and versioned by the
existing rules.

Rejected: bundling `merge.ts` into `sync-worker` and writing D1 directly, as
keeper-core §3 implied ("calls `mergeUpdate`"). Same reasons as keeper-mcp §2:
one writer, one schema, one place every write passes; and the room would need
its own membership and policy checks. Cost: one service-binding hop per flush,
every two seconds per active page.

**Hibernation.** No timers in the object; the alarm is the only clock. With no
sockets and no pending rows the object holds nothing and is evicted. KC1's
done-when reads it from `wrangler tail` logs: a `room.loaded` line on wake and
no activity while idle.

**Writes that did not come through the room.** After every successful merge
whose request did not carry `x-keeper-origin: room` (an HTTP-fallback tab, an
agent, a restore), `pages-worker` posts the update to
`sync-worker`'s internal `POST /internal/rooms/{org}/{page}/apply`
(`ctx.waitUntil`, fire and forget) with the actor's kind, id and display name.
The room, if it is awake, applies and relays it; if it is asleep it ignores it
(the next load reads the stored document). For an agent it adds a transient
awareness entry (the connection's name, a fixed agent colour) for five
seconds, which is how the agent shows in the presence bar while it writes.
This needs `pages-worker` to bind `sync-worker` while `sync-worker` binds
`pages-worker`: a binding cycle, added to `ACKNOWLEDGED_BINDING_CYCLES` in
`tests/config-worker/src/deployment-config.test.ts`, and landed in a later
merge than `sync-worker` itself (a binding to a missing Worker fails the
deploy). Rejected: having each caller notify the room (the edge after a save,
`mcp-worker` after a tool): every future writer would have to remember.

**Limits.** A Durable Object WebSocket message is at most 1 MiB, and a page
document may be 1 MiB. Sync step 2 of a document near the limit is sent in
chunks of 512 KiB as several update frames (Yjs updates merge in any order).

## 2. The ticket and the edge

**The ticket.** `POST /v1/organizations/{org}/pages/{id}/room-ticket`, a
normal bearer request through the edge, forwarded to `sync-worker`, which asks
`pages-worker` `GET …/pages/{id}/access` (new; `{ read, write }` for the actor,
404 when not readable) and answers `{ ticket, url, expiresAt }`. The ticket is
`base64url(payload).base64url(HMAC-SHA256(payload))` with payload
`{ v: 1, sub: usr_…, name, org, page, write, exp: now + 60 s, nonce }`,
signed with `ROOM_TICKET_SECRET`, a runtime secret of `sync-worker` only,
generated in its `preDeployCommand` when absent. Single use: the room records
each nonce in its storage until the ticket's expiry and refuses a second use.

**The socket.** `GET /v1/organizations/{org}/pages/{id}/room?ticket=…` with
`Upgrade: websocket`. The ticket is in the query string because a browser
cannot send headers on a WebSocket; it is single use and dead in 60 seconds,
so one that reaches a log is useless. `sync-worker` checks signature, expiry,
that `org` and `page` match the path, and the `Origin` header against the
edge's allowed origins (the app's origin and localhost), then hands the
request to the room.

**The edge** (`apps/api-edge/src/room-facade.ts`), dispatched in `index.ts`
**before** `handlePreflight` and returned **without** `applyCorsHeaders`:
- the upgrade route: no `resolveActor`; `enforceRateLimit` called for its
  decision only, family `pages_room` keyed on the client IP (identity
  120/min); a 429 is a plain response; otherwise
  `env.SYNC_WORKER.fetch(request)` with the request passed whole (its
  `Upgrade` and `Sec-WebSocket-*` headers intact), and the downstream
  `Response` returned as the same object, never rebuilt.
- the ticket route: an ordinary authenticated facade (family `pages_room`,
  identity 60/min per token), with CORS as usual.
- New binding `SYNC_WORKER`, added after `sync-worker` exists.

Rejected: sending the session token as `?token=` (a 30-day bearer in URLs and
logs); cookies (the app has none and is cross-origin to the edge); the
`Sec-WebSocket-Protocol` header trick (works, but every proxy and the
browser's error messages treat it as a protocol name, and it buys nothing a
60-second single-use ticket does not).

## 3. The app on the room

- `lib/room-sync.ts` (pure TS, tested in `tests/web-console-next`): the
  y-protocols client. It asks for a ticket, opens the socket, runs sync step
  1/2, sends local updates, applies remote ones with `REMOTE_ORIGIN`, carries
  an `awareness`, and reconnects with a fresh ticket (1 s, 2 s, 4 s … 30 s).
  Rejected: `y-websocket`'s provider, which reuses one URL for every
  reconnect (a ticket is single use) and cannot hand over to HTTP.
- `use-doc-sync.ts` chooses: the room first; HTTP `DocSync` (as built) when a
  ticket cannot be had, the socket does not open within five seconds, or it
  drops three times in a minute; while on HTTP it tries the room again every
  60 seconds. Both converge by state vector, so switching loses nothing. The
  status line keeps its words ("Saved", "Saving…").
- **Presence bar** in the top bar, left of Share: up to five 24px circles with
  initials (colour from a hash of the user id, eight colours that pass AA on
  both themes), "+n" after five, a tooltip with the name; an agent shows its
  connection's name with a small bot glyph. The viewer is not shown.
- **Cursors**: `withCollaboration` gets `provider: { awareness }` and the
  user's name and hashed colour, so BlockNote draws named carets and
  selections.

## 4. History

**Routes** (`pages-worker`, through the edge in `pages-facade.ts`):

```
GET  /v1/organizations/{org}/pages/{id}/versions?cursor=      page.read
       → { versions: [{ id, actor, actorType, reason, createdAt }] }, newest first, 50 a page
GET  /v1/organizations/{org}/pages/{id}/versions/{ver}        page.read
       → { version, state }   (base64 Yjs state)
POST /v1/organizations/{org}/pages/{id}/versions/{ver}/restore   page.update
       → { seq, versionId }
```

**Restore** builds, on throwaway copies, the update that turns the current
document into the version's content: the version's blocks are read from a copy
of its state, and written with `blocksToYXmlFragment(blocks, copyOfCurrent)`,
whose minimal-change write keeps unchanged blocks' identity; the diff against
the current state vector is the update. It goes through `mergeUpdate` with a
new option `versionReason: "restore"`, which always writes a version (actor
the member), and the before-state rule keeper-mcp adds for agent writes
applies, so the state just before the restore is kept and the restore can be
undone. People typing in the open room receive it like any other write.

**The panel.** A clock button in the top bar opens a 320px right panel on the
sidebar background: versions grouped by day, one line each — time, who (member
name from the members list; an agent's connection name with the bot glyph),
and "Restored" for restores. Choosing one replaces the editor with a read-only
BlockNote view of that version (same schema), under a one-line banner "Viewing
14:02 · Restore · Close". Restore asks once ("Restore this version? The
current page is kept in history.") and closes the panel. The list loads 50 at
a time.

## 5. Comments

**The resource**, migration `230_pages_comments` (or the next free in tens):

```
kp_comments
  id           text   UUID, cmt_<32hex>
  org_id       text
  page_id      text
  block_id     text   the block the thread is on; kept if the block is deleted
  thread_id    text   the thread's first comment (itself for the first)
  author       text   usr_… or agc_…
  author_type  text   user | agent
  body         text   ≤ 4,000 chars; mentions as @[usr_…] or @[pg_…]
  resolved_at  text   on the thread's first comment only
  resolved_by  text
  edited_at    text
  deleted_at   text   a deleted comment keeps its row and shows "Comment deleted"
  created_at   text
  index (org_id, page_id, thread_id, created_at)
```

**Routes** (through the edge):

```
GET    …/pages/{id}/comments?state=open|resolved     page.read   → { threads: [{ id, blockId, resolvedAt, comments: […] }] }
POST   …/pages/{id}/comments   { blockId, body, threadId? }       page.comment
PATCH  …/pages/{id}/comments/{cmt}   { body }  author only        page.comment
PATCH  …/pages/{id}/comments/{cmt}   { resolved: true|false }  thread's first comment   page.comment
DELETE …/pages/{id}/comments/{cmt}   author, or owner and admin   page.comment
```

A new policy action `page.comment` for `owner`, `admin`, `builder` and
`viewer` (a viewer can comment, as Notion's "can comment"). An agent comments
only with a write connection. Events: `comment.created`, `comment.resolved`.

Rejected: BlockNote's built-in comments. They anchor threads to text ranges
with marks inside the document, which the server schema must then know, and
their thread store is either inside the Yjs document (comments become page
content, restored and versioned with it) or a REST store with its own shape.
Block-level threads in a table are simpler to authorize, list, notify and
expose over MCP; a text-range anchor can be added later as a block's prop.

**In the page.** A block with open threads shows a speech-bubble glyph with
the count in faint text in the right margin; the side menu's block menu gains
"Comment". Either opens a popover anchored to the block: the thread, a reply
field with `@`, and "Resolve" (a check) in its header. A comments button in
the top bar opens the right panel with every open thread in document order
(threads on deleted blocks last, marked "On a deleted block"), and a
Resolved toggle. At 375px the popover is a bottom sheet.

## 6. Mentions

- A person mention is a new inline type `mention` (`{ userId }`, no content)
  in `@saas/blocks/schema`, registered in the app and in `pages-worker`'s
  server editor in the same PR, as keeper-files requires for every custom
  type. A page mention is keeper-files' `pageLink`.
- Typing `@` in a page opens a suggestion menu: members (from the members
  list, with names) then pages (title search, `GET …/pages?q=` from
  keeper-mcp). People render as "@Name" in the accent colour; pages as the
  page link.
- In comment bodies, the same menu writes `@[usr_…]` and `@[pg_…]`, rendered
  the same way.
- **`kp_mentions`** (migration `240_pages_mentions`): `org_id, page_id,
  block_id, target_kind (user | page), target_id`, primary key on all but
  `org_id`. It is rebuilt inside `mergeUpdate`'s batch from the projection,
  like `kp_blocks`. The merge compares the user mentions before and after:
  each new (block, user) pair is a new mention, written to the inbox in the
  same batch (§7). keeper-sharing's backlinks can read the page rows.

## 7. The inbox and email

**The resource**, migration `250_pages_inbox`:

```
kp_inbox_items
  id           text   inb_<32hex>
  org_id       text
  user_id      text   the recipient, usr_…
  kind         text   mention | comment | reply
  page_id      text
  block_id     text
  comment_id   text   for comment and reply
  actor        text   usr_… or agc_…
  actor_type   text
  created_at   text
  read_at      text
  archived_at  text
  index (org_id, user_id, archived_at, created_at DESC, id DESC)
```

Who gets an item: a member mentioned in a page (once per block per day,
enforced by the insert's `WHERE NOT EXISTS` on the same user, block and kind
in the last 24 hours, since a unique index cannot say "per day"; a mention
removed and re-added the same day is not news), a member mentioned in
a comment, and earlier participants of a thread when it gets a reply. Never
the actor. Never someone who cannot read the page at that moment (checked
with the authorization context before the row is written).

**Routes** (through the edge):

```
GET   /v1/organizations/{org}/inbox?filter=unread|all|archived&cursor=   own items, with page title and icon
        → { items, unreadCount }
PATCH /v1/organizations/{org}/inbox/{id}   { read?, archived? }          own only
POST  /v1/organizations/{org}/inbox/read-all
```

**The Inbox** is the sidebar row the UI brief reserved ("Inbox (when it
exists)"), with an unread count in faint text. It opens a panel beside the
sidebar: one line per item ("Ada mentioned you in Trip plan", a snippet of the
block or comment, "2h ago"), unread in full text colour; choosing one opens the
page, scrolls to the block, flashes it, and marks the item read. Tabs: Unread,
All, Archived. The count refreshes every 60 seconds and on window focus.

**Email.** `pages-worker` binds `NOTIFICATIONS_WORKER` and `IDENTITY_WORKER`;
`pages-worker` is added to `NOTIFICATIONS_INTERNAL_ACTOR_VALUES` and to
identity-worker's internal caller allow-list. After the batch that wrote an
inbox item, `ctx.waitUntil` looks up the recipient's email and name and calls
`enqueueNotification` (category `product`, idempotency key the inbox item's
id) with a new template: `page.mentioned` or `comment.created` (for a comment
mention or a reply), added to `apps/notifications-worker/src/templates/index.ts`.
Each email says who, which page, a snippet, and a link to
`<APP_ORIGIN>/w/<slug>/p/<page>#block-<id>`. The recipient's notification
preferences (`/v1/notifications/preferences`) are honoured by
notifications-worker as for every other template. One email per item; a
digest is out of scope.

## 8. MCP tools

Registered in `apps/mcp-worker` with keeper-mcp's plumbing (scope enforced by
`pages-worker`, idempotency keys, the data envelope around page and comment
text):

| Tool | Input | Access |
|---|---|---|
| `list_versions` | `pageId`, `cursor?` | read |
| `restore_version` | `pageId`, `versionId`, `idempotencyKey` | write |
| `list_comments` | `pageId`, `state?` | read |
| `add_comment` | `pageId`, `blockId`, `body`, `threadId?`, `idempotencyKey` | write |
| `resolve_comment` | `pageId`, `threadId`, `resolved?`, `idempotencyKey` | write |

Comment bodies are returned inside the envelope, since they are written by
people. The manifest test grows to fifteen tools.

## 9. Events, secrets and Cloudflare resources

- Events: `comment.created`, `comment.resolved`, `page.version_restored`.
- Runtime secret `ROOM_TICKET_SECRET` (sync-worker), generated in its
  `preDeployCommand` when absent.
- One Durable Object namespace (`PageRoom`) in `sync-worker`, with its
  `migrations` tag repeated in every env block. No KV, no R2.
- New components: `sync-worker`, `sync-worker-tests` (`profile: verify`).
- New bindings: edge → `SYNC_WORKER`; `sync-worker` → `PAGES_WORKER`;
  `pages-worker` → `SYNC_WORKER`, `NOTIFICATIONS_WORKER`, `IDENTITY_WORKER`.
- `pages-worker` var `APP_ORIGIN` per environment for email links.

## 10. Parity rows

| # | Row | Where |
|---|---|---|
| 18 | edit a page with someone else at once, with cursors | KC-1, KC-2, KC-3 |
| 19 | see a page's history and restore a version | KC-4, KC-5 |
| 20 | comment on a block, reply, resolve | KC-6, KC-7 |
| 21 | mention a person or a page, and get an inbox notification | KC-8, KC-9, KC-10 |

## 11. Where this departs from keeper-core

- keeper-core §3 has the room "call `mergeUpdate`"; the room calls
  `pages-worker`'s merge route per person instead (§1).
- keeper-core §3 has "an MCP write while a room is open goes to the room over
  a service binding"; instead every write not from the room is broadcast to
  it by `pages-worker`, whoever made it (§1).
- keeper-core §2 lists `GET …/room` as a WebSocket upgrade "forwarded to
  sync-worker"; it needs a ticket route beside it and a path through the edge
  that skips the CORS and rate-limit wrappers (§2).
- keeper-core KP3 says "inbox entries through the baseline's notifications";
  those are email only, so the inbox is `kp_inbox_items` and email is the
  notifications worker's job (§7).
- keeper-core §1's `kp_comments` gains `author_type`, `resolved_by`,
  `edited_at` and `deleted_at`; `kp_mentions` is new.

## 12. Out of scope

Text-range comments and suggestions (tracked changes); emoji reactions;
email digests and per-page notification settings; push notifications;
following a page; offline editing (keeper-offline); presence outside a page
(who is in the workspace); version naming and manual snapshots; diffs between
versions (the preview is the whole version); inbox push over the socket.

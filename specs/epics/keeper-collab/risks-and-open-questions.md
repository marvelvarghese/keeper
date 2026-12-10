# keeper-collab — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KC-A — a WebSocket through the edge (RESOLVED)

The edge's CORS and rate-limit wrappers rebuild every `Response`, which drops
`webSocket`, and its facades drop `Upgrade` headers. The room path is
dispatched before preflight handling and returned untouched; the rate limit
is applied as a decision only. A test asserts the edge returns the very
object `SYNC_WORKER.fetch` returned for a 101.

## KC-B — authenticating a socket from a browser (RESOLVED)

A 60-second, single-use, HMAC-signed ticket bound to user, page and write
access, issued over the normal bearer path and checked by `sync-worker`
alone. Rejected the session token in the URL (30 days, logged), cookies (none,
cross-origin), and the subprotocol header trick (no gain). Plus an `Origin`
check, since a ticket in a page an attacker controls is the remaining
cross-site risk.

## KC-C — access revoked while a socket is open (RISK, mitigated)

A ticket's `write` was true when issued. `pages-worker` re-authorizes every
flush, so a person removed from the workspace stops persisting within two
seconds and their sockets are closed with 4403. What they typed in those two
seconds was relayed to others in the room but never stored; a reload of the
others' tabs drops it. Read access ends at the same moment. A viewer's socket
never sends updates that the room accepts.

## KC-D — the room loses at most two seconds (RISK, carried from keeper-core KP-G)

Updates are written to the room's SQLite storage before they are relayed, so a
crashed or evicted room keeps them and flushes on its next alarm. Clients also
resend what the server lacks on reconnect, because Yjs sync is state-based.

## KC-E — the binding cycle between pages-worker and sync-worker (ACCEPTED)

`sync-worker` calls `pages-worker` to load and flush; `pages-worker` calls
`sync-worker` to broadcast writes made elsewhere. The config test lists the
cycle as acknowledged, and the bindings land in two merges in order. The
broadcast is fire and forget, so a `sync-worker` outage never fails a save.

## KC-F — flush load on pages-worker (RISK)

An active page flushes every two seconds per person, each flush a full
`mergeUpdate` (load, apply, project, batch). For ten people in one page that is
five merges a second on one page, each retrying on `seq` conflicts. The flush
merges all pending updates per person into one; if conflict retries show up in
logs, the room moves to one combined flush per alarm with the newest editor as
actor and per-person attribution in the version rows only.

## KC-G — restore through the minimal-change writer (RISK)

Restore reads the version's blocks through the server editor on a copy and
writes them into a copy of the current document. Blocks of a type the server
does not know are lost in a restore. With every custom type in
`packages/blocks` (keeper-files) that set is empty today; the restore test
includes each custom type.

## KC-H — comment anchors on deleted blocks (ACCEPTED)

A thread keeps its `block_id` when the block is deleted, and is listed last in
the panel as "On a deleted block". Restoring a version that has the block
brings the thread's anchor back.

## KC-I — email on prod (RISK, owner)

No email delivers on prod until keeper-release sets a sending domain. Inbox
items work regardless; emails are recorded and sent once mail works. On stage,
`DEBUG_DELIVERY` records the send without mailing, which is what KC-10 checks.

## KC-J — email volume (OPEN, the owner decides)

One email per inbox item can be many for a busy thread. Notion batches. This
epic sends one per item, with the item id as the idempotency key. The owner
decides whether a digest (a cron, and the account is at its five-cron limit
per the baseline map) belongs in a later epic or this one.

## KC-K — viewers can comment (SETTLED, revisit in keeper-sharing)

`page.comment` is given to `viewer`, as Notion's "can comment" level.
keeper-sharing's page grants (view, comment, edit, full) replace the workspace
role for this decision; revisit there.

## KC-L — rows that need prod sign-in (RISK)

Parity rows 18–21 must be verified on prod, where nobody can sign in until
keeper-release's first task. KC-12 verifies on stage and leaves them unticked
with the reason until then.

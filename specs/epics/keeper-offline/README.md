# Epic: keeper-offline (KN)

**Keeper stops working the moment the network does: the editor loads each page
from the server, unsaved edits live only in a tab's memory, and there is no app
to install. AFFiNE and AppFlowy lead with offline apps; Keeper deliberately
did not (risk KP-M), and the payoff is now: every page is already a Yjs
document, and the save loop already sends updates against a state vector, so
offline is a local store and a replay, not a rewrite. This epic keeps
documents in IndexedDB, queues tree changes in an outbox, caches the app in a
service worker, then installs the same web app as a PWA and wraps it as a
desktop app. The server stays the only judge of access: nothing local is
trusted after reconnect that the server would not accept from a live client.**

This is for the member who writes on a train, on a flaky café connection, or
wants Keeper in the dock with a shortcut for quick notes. When it ships the
pages they use most are on their device, edits made offline merge without
conflicts when the network returns, Keeper installs from the browser on every
platform, and a desktop app exists for macOS, Windows and Linux.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KN** (KN1–KN3) |
| Owner(s) | `apps/web-console-next` (the local store, outbox, service worker, install) · `apps/pages-worker` (client-chosen ids, the deterministic seed) · `apps/desktop` (the Tauri shell) · `packages/contracts` + `packages/sdk` (the wire) |
| Builds on | keeper-core KP1 as built · keeper-collab (KC): the room the editor reconnects to · keeper-sharing (KS): access can change while offline · keeper-blocks (KB) KB-1: the schema-version guard an old cached app needs · keeper-databases (KD): row values in the outbox |
| Changes | Adds a service worker, IndexedDB stores and an outbox to the app, two small server changes, and a new `apps/desktop`. No new Worker, no new table. |
| Decisions locked | (1) Documents persist locally with `y-indexeddb`; reconnect is the Yjs sync the app already does (send what the server lacks, take what it has). (2) Page metadata changes go through an outbox replayed in order with `Idempotency-Key`, and pages created offline carry a client-made id. (3) A new page's seed document is deterministic, so a page seeded offline and the server's seed are the same Yjs content. (4) The desktop app is Tauri 2 loading the hosted app, not Electron and not a bundled copy. (5) Phones get the PWA first; native store wrappers are the owner's call. (6) The server remains the only authority on access; local data is wiped on sign-out and a refused write is never retried as someone else. |
| Gate | KN-1 is invisible (server changes); KN-2 is the first visible change (works offline). |
| Shipped as | |

## Read order

1. `design.md` — the local stores, sync on reconnect, the service worker, install, the desktop app
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KN1 — offline on the web | client ids, deterministic seed, service worker, local documents, outbox, offline set, wipe on sign-out | a member edits and creates pages offline and everything syncs on reconnect |
| KN2 — install it | PNG icons, install entry, iOS meta, update prompt | Keeper installs on desktop, Android and iOS and opens offline |
| KN3 — the desktop app | `apps/desktop` (Tauri 2), deep links, quick note, signed releases | a desktop build opens offline and a global shortcut captures a note |

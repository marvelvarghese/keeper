# keeper-offline — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KN-n-<slug>` branch with the `Orun-Task: KN-n` trailer, created in
Orunbase with its contract first (`docs/keeper/STATE.md` §5). A milestone is ✅
when its "done when" list is true on stage, recorded in
`IMPLEMENTATION-STATUS.md`. Offline behaviour is verified in a real browser
with the network switched off in devtools, and the steps are written in the PR.

## KN1 — offline on the web

The server first (client ids and the deterministic seed), then the service
worker and local documents, then the outbox and the offline set with the
sign-out wipe. The app's offline logic lives in plain `.ts` modules
(`outbox.ts`, `offline-set.ts`, the reconnect step in `doc-sync.ts`) so the
jest suite, which has no DOM, tests it with a fake IndexedDB
(`fake-indexeddb`) and a fake client.

**Done when**
- `POST …/pages` accepts a client id, replays an identical create as 200, and the seed is byte-identical on server and browser
- on stage, offline, a favourite page opens, takes edits, survives a reload, and its edits reach the server on reconnect
- two browsers that edited the same page offline both show both edits after reconnect, with no duplicated root block
- a page and a sub-page created offline appear on the server in order with the ids the browser made
- an outbox op the server refuses rolls back with one toast; refused document edits appear under Unsynced changes
- signing out leaves no `keeper:` IndexedDB database and no data cache behind (checked in devtools, recorded in the PR)

**Tasks**
- KN-1: client-chosen page ids and the deterministic seed
- KN-2: the service worker and local documents (y-indexeddb, reconnect, the offline indicator)
- KN-3: the outbox for page metadata and row values
- KN-4: the offline set, the persisted cache, unsynced changes, and the wipe on sign-out

## KN2 — install it

**Done when**
- Lighthouse's installability check passes on stage, and the app installs from Chrome on macOS and Android
- on iOS Safari, Add to Home Screen gives the Keeper icon and the app opens offline from it
- the workspace menu shows Install app only where the browser can install it
- a new deploy shows "A new version of Keeper is ready" with Reload, and reload picks up the new version

**Tasks**
- KN-5: the PWA: icons, manifest, iOS meta, install entry, update prompt

## KN3 — the desktop app

**Done when**
- `apps/desktop` builds on a `desktop-v*` tag for macOS, Windows and Linux in GitHub Actions and the artefacts open the prod app
- the desktop app works offline as the web does and opens `keeper://` links to the right page
- Cmd/Ctrl+Shift+K opens a quick note that becomes a page, offline included
- once the owner provides certificates, builds are signed and notarised and update themselves
- parity row 41 is verified on prod and ticked in parity-check.md

**Tasks**
- KN-6: the Tauri shell, deep links, quick note, notifications, unsigned builds
- KN-7: signed and notarised releases and auto-update

## Sequencing note

KN1 needs keeper-blocks KB-1 (the seed function lives in its package, and its
schema-version guard is what makes a weeks-old cached app safe), and works
best after keeper-collab (KC), whose room makes reconnect live; without KC it
reconnects over HTTP. keeper-sharing (KS) must have landed so that the refusal
paths (§5 of the design) are tested against real grants. keeper-databases (KD)
is needed only for the `row.values` op; without it KN-3 ships page ops alone.
KN2 follows KN1 directly. KN3 needs KN1 (offline is the reason to have the
desktop app) and KN-7 waits on the owner's certificates (KN-G). Phone store
apps are not scheduled (KN-F).

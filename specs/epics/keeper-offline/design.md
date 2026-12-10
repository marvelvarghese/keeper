# keeper-offline — design

## 0. What exists to build on

- `apps/web-console-next/src/lib/doc-sync.ts` already sends a page's local
  changes as one Yjs update with the tab's state vector, and applies what the
  server answers (what the tab lacks) with `REMOTE_ORIGIN`. Merging an update
  twice is a no-op. That is the whole of conflict-free reconnect for documents;
  what is missing is a place for the document to live between tabs and across
  a reload.
- `page-editor.tsx` loads the document with `client.pages.getDoc` before it
  creates the editor, and "never creates content locally": new pages are
  seeded on the server by `seedDoc` in `apps/pages-worker/src/doc/merge.ts`,
  which builds the first paragraph with a random Yjs client id and a random
  block id. Two seeds of one page would leave two root paragraphs.
- Page ids are minted by the server (`POST …/pages` answers the new `pg_` id).
- The edge replays unsafe requests by `Idempotency-Key` for 24 hours
  (`apps/api-edge/src/idempotency.ts`) on every pages route except the
  document save.
- The bearer token is in `localStorage` (`src/lib/session.tsx`); the app is
  fully client-rendered; TanStack Query is the cache (`src/lib/query.ts`).
- The app already serves `/manifest.webmanifest` (`src/app/manifest.webmanifest/route.ts`)
  with one SVG icon and `display: standalone`.

## 1. Server changes (two, small)

**Client-chosen page ids.** `CreatePageRequest` in `packages/contracts/src/pages.ts`
gains `id?: string` (`pg_<32hex>`, a v4 UUID the client made). pages-worker's
`handleCreatePage` uses it when present: an id that already exists in the same
workspace with the same parent and title answers `200` with that page (a
replay); one that exists otherwise answers `409 conflict`; an id that is not a
v4 UUID answers `422`. The id is not a capability: access to the new page is
still decided by its parent.

**A deterministic seed.** `seedDoc` builds the seed with a fixed Yjs client id
(`0`) and a block id derived from the page id
(`seed-<first 12 hex of the page id>`), so the seed update for a page is the
same bytes wherever it is made. An offline client seeds a page it created with
the same function, `seedUpdateForPage(pageId)`. Building the update needs
BlockNote's `blocksToYXmlFragment`, so the function cannot live in
`packages/contracts` (which has no dependencies); it lives in
`packages/blocks` (keeper-blocks KB-1), which both sides already
import, and a test asserts the server's seed and the browser's seed are
byte-identical.
Pages created before this change keep their random seeds; nothing is migrated.

Rejected: forbidding page creation offline (the most common offline action
is "new note"); letting the client create a page's content without a seed
rule (two roots, the bug the current comment in `page-editor.tsx` exists to
prevent).

## 2. The local stores (all IndexedDB, all in the app)

One IndexedDB database per signed-in user and workspace:
`keeper:<usr_id>:<org_id>`. Inside it:

| Store | Holds | Written by |
|---|---|---|
| `doc:<pg_id>` (one `y-indexeddb` database per page, named `keeper:<usr>:<org>:doc:<pg>`) | the page's Yjs updates | `y-indexeddb`'s `IndexeddbPersistence` bound to the page's `Y.Doc` |
| `outbox` | ordered metadata operations not yet acknowledged | the app's mutations (§3) |
| `query-cache` | the persisted TanStack Query cache: the tree, favourites, recents, page records, database queries | `@tanstack/query-async-storage-persister` with `persistQueryClient`, max age 7 days |
| `offline-set` | which pages are kept available and when each was last synced | the offline set logic (§4) |
| `unsynced` | pages whose local edits the server refused, kept for export | doc-sync on a permanent refusal (§5) |

**Opening a page** (`page-editor.tsx`): create the `Y.Doc`, attach
`IndexeddbPersistence`, wait for its `synced` event (local content is in);
then, if online, `getDoc` and apply the server's state with `REMOTE_ORIGIN`,
and send `Y.encodeStateAsUpdate(doc, serverStateVector)` (what the server
lacks) through the existing save path. If offline, open the local document
alone; if there is none, show "Not available offline" in faint text. The
editor is created on the document after the first of these settles, so the
"never create content locally" rule holds: content comes from the store or the
server, and a new page's seed is the deterministic one.

**While offline** doc-sync's queue keeps growing in memory and `y-indexeddb`
keeps every update on disk, so a reload loses nothing. On `online`, doc-sync
resumes; because the next save carries the tab's state vector, the server
answers with everything the tab missed.

**With the live room** (keeper-collab), reconnect is the room's Yjs sync
handshake (step 1 and step 2), which is the same exchange; the room and HTTP
paths both end in `mergeUpdate`.

Rejected: a custom local database of blocks (a second model to keep in step
with the Yjs document); `y-indexeddb` alternatives such as storing the whole
encoded state on every change (rewrites up to 1 MB per keystroke).

## 3. The outbox

Every mutation that is not a document save goes through one function,
`enqueue(op)` in `src/lib/outbox.ts` (pure TypeScript, tested without a DOM):

```ts
type OutboxOp =
  | { kind: "page.create"; id: string; body: CreatePageRequest & { id: string } }
  | { kind: "page.update"; pageId: string; body: UpdatePageRequest }
  | { kind: "page.trash" | "page.restore"; pageId: string }
  | { kind: "favorite.put" | "favorite.delete"; pageId: string }
  | { kind: "row.values"; rowId: string; body: Record<string, unknown> };   // keeper-databases' values route
// stored as { seq, op, idempotencyKey, createdAt, attempts, lastError }
```

The mutation applies optimistically to the TanStack cache, then the outbox
sends ops one at a time in `seq` order, each with its own `Idempotency-Key`
(made at enqueue, so a retry after a lost response replays the stored answer
for 24 hours; `page.create` is idempotent past that through its client id).
Answers:

- `2xx`: drop the op, reconcile the cache with the answer.
- `429`: wait `Retry-After`, keep order.
- network error, `5xx`: back off (1 s doubling to 30 s), keep order.
- `404` (gone or no longer visible), `409 page_in_trash`, `422`: the op is
  dropped, the optimistic change rolled back, and one toast says what did not
  apply ("Couldn't move 'Trip plan'"). Ops that depend on it (a child created
  under a page whose creation failed) fail with it.

Ordering is per workspace and strict: a create must land before an update of
the same page. Two devices that both renamed a page offline end with the name
from whichever replayed last (last writer wins on metadata, ACCEPTED, risk
KN-D). Database cell edits are last writer wins per cell for the same reason.

## 4. What is available offline

The **offline set** is: every page opened in the last 14 days, every
favourite, and their ancestors' records (for breadcrumbs), capped at 200 pages
or 50 MB of documents. While online and idle, a background task in the app
(`src/lib/offline-set.ts`) fetches documents of offline-set pages that are
missing or older than their `updatedAt`, one at a time, pausing on battery
saver (`navigator.connection.saveData`) and on any `429`. A page leaving the
set has its local document deleted unless it has unsent changes.

Offline, the sidebar tree, Home and quick find (titles) come from the
persisted query cache; pages not in the set show faint and open to "Not
available offline". Database views show the last cached query results,
read-only except cell edits that go to the outbox. Search beyond titles,
sharing, history and comments say "Available when you're online" in place of
their content.

**The indicator.** One quiet icon in the top bar, left of the page actions:
a cloud with a slash when offline, a small spinner while the outbox or a
document is sending, nothing when everything is on the server. Its tooltip
says how many changes are waiting.

## 5. Access stays on the server

- The server decides every write as it does today; an outbox op or document
  save that the server refuses is never retried under another identity and
  never silently dropped: refused document edits move to the `unsynced` store,
  listed under Settings → My account → "Unsynced changes" with "Export as
  Markdown" (client-side, BlockNote's `blocksToMarkdownLossy`, which has a DOM
  in the browser) and "Discard". That is the only place they go.
- Sign-out (`src/lib/session.tsx`) deletes every `keeper:<usr>:*` IndexedDB
  database, the persisted query cache and the service worker's data caches,
  before clearing the token. A second user on the same browser sees nothing of
  the first.
- A `401` while syncing stops all sending and asks for sign-in; nothing is
  deleted until the person signs out or signs in as someone else.
- Local data is not encrypted at rest (ACCEPTED, risk KN-E): it has the same
  protection as the browser profile, as in Notion's desktop app.

## 6. The service worker

A hand-written `public/sw.js` (no `next-pwa`: it is a webpack plugin tied to
older Next versions and does not know OpenNext), registered from
`src/app/providers.tsx` in production builds only.

- **Precache** at install: the app's build manifest of `/_next/static/**`
  chunks (read from a small JSON the build writes,
  `scripts/sw-manifest.mjs` run after `next build`), `/icon.svg`,
  `/manifest.webmanifest`, and an offline shell.
- **Navigations** (`/w/*`, `/login`, `/welcome`): network first with a 3-second
  timeout, falling back to the cached response for that URL, then to the
  cached response of the most recent `/w/[workspace]/home`. KN-2 starts with a
  spike to confirm a cached App Router HTML for one `/w/…/p/[pageId]` URL
  hydrates correctly when served for another page id; if it does not, the
  fallback is per URL only and the offline set pre-fetches each page's HTML
  too.
- **API calls** to the edge are never cached by the service worker: offline
  data comes only from IndexedDB, so the worker never holds a response that
  belonged to another user.
- **Updates**: a new service worker waits; the app shows a toast "A new version
  of Keeper is ready" with "Reload" (KN-5). keeper-blocks' schema-version guard
  (KB-1) is what keeps a waiting old version from deleting a newer block.

## 7. Install: the PWA (KN2)

- Manifest: PNG icons 192, 512 and a 512 maskable, generated from the mark
  into `public/icons/` at build; `apple-touch-icon`; `theme_color` per theme;
  `id: "/"`, `scope: "/"`, `start_url: "/?source=pwa"`; shortcuts "New page"
  and "Search".
- iOS: `apple-mobile-web-app-capable`, status bar style, and a splash colour in
  `src/app/layout.tsx` metadata.
- An "Install app" row in the workspace switcher menu when the browser fired
  `beforeinstallprompt`, and on iOS Safari a small sheet with the Share → Add to
  Home Screen steps (one line and the icon, no paragraph).
- Phones: the responsive app (works at 375px already) is the phone app.
  Installed PWAs on iOS keep their storage; a non-installed Safari tab may lose
  IndexedDB after seven days unused, which the offline indicator shows as
  "Not available offline" rather than failing.

**Phones decided: PWA first.** One codebase, the same editor, updates on
deploy, no store review. Native wrappers (Capacitor around the hosted app,
for store presence and push notifications on iOS) are an owner's call (KN-F),
not scheduled. Rejected: React Native or Flutter apps (a second editor;
BlockNote is a web editor and AppFlowy's choice of Flutter is why it rewrote
its editor).

## 8. The desktop app (KN3)

**Decided: Tauri 2.** A new directory `apps/desktop` with `src-tauri/`
(Rust, `tauri.conf.json`) whose main window loads the hosted app URL for the
environment (`https://keeper-web-console-next-prod.cookpool.workers.dev`, or
the custom domain when it exists). The web app's service worker and IndexedDB
work inside the system WebView, so offline behaviour is the web's. Native
additions, each small:

- `keeper://` deep links (Tauri's deep-link plugin) open `/w/<ws>/p/<id>` in
  the window; the app's "Copy link" offers the desktop form when it runs in
  Tauri (`window.__TAURI__` present).
- A global shortcut (default Cmd/Ctrl+Shift+K) opens a small quick-note window
  that creates a page in the last workspace through the outbox.
- Native notifications for new inbox entries (keeper-collab), polled every 60
  seconds while the window is hidden.
- The window remembers its size; the title bar is native.
- Auto-update with Tauri's updater from GitHub Releases, signed with a Tauri
  update key (a runtime secret of the release workflow).

Because the window's origin is the hosted app's origin, the edge's CORS list
(`apps/api-edge/src/cors.ts`) does not change. Builds run in a GitHub Actions
workflow `.github/workflows/desktop.yml` on a `desktop-v*` tag (the orun
pipeline builds Workers and the console, not Rust), producing unsigned builds
first (KN-6) and signed, notarised ones once the owner has the certificates
(KN-7, risk KN-G).

Rejected: Electron (a 100 MB-plus download bundling Chromium whose security
updates become ours; Keeper needs no Node APIs in the window); bundling a
static copy of the app inside the desktop build (the app is a Next App Router
build served by OpenNext, not a static export, and a bundled copy would drift
from the server's API); Tauri's WebView quirks on Linux (WebKitGTK) are
ACCEPTED, tested on one distribution (KN-H).

## 9. Events, secrets and resources

No new events. New secrets live only in the desktop release workflow:
`TAURI_SIGNING_PRIVATE_KEY`, and once bought, `APPLE_CERTIFICATE`,
`APPLE_ID`/`APPLE_TEAM_ID` for notarisation and a Windows code-signing
certificate. No new Cloudflare resource.

## 10. Parity row

From `parity-check.md`: **41** (work offline; desktop and phone apps). The
"Offline and native apps" line of the reference table changes from "no" to
"yes (PWA and desktop)" when KN3 ships.

## 11. Out of scope

- Offline search of page text (titles only, from the cache).
- Offline sharing, history, comments, imports and exports.
- Native phone apps in the stores (KN-F), widgets, share extensions.
- Encrypting local data at rest.
- Offline for a workspace not opened on that device.
- End-to-end encryption (keeper-core §8).

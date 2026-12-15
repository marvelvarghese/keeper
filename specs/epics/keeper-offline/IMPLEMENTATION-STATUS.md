# keeper-offline (KN) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KN1 — offline on the web | ✅ on stage 2026-12-15: KN-1, KN-2, KN-3 verified with a real network cut; KN-4 verified after the wipe fix (#57) | #53, #54, #55, #56, #57 |
| KN2 — install it | KN-5 in review | |
| KN3 — the desktop app | KN-6 merged: Tauri 2 shell, deep links, quick note; Rust compiles and its tests pass in CI; unsigned bundles build on a desktop-v* tag; KN-7 (signing) waits on the owner (KN-G) | #58 |

## Verified on stage

- **KN-1 (2026-12-15).** A create with a client v4 `pg_` id answered 201;
  the same create again 200 with the same page; another title 409; the same
  id from another workspace 409 with empty details; a non-v4 id 422; the
  page listed once. New pages' first block id is `seed-<12 hex>`.
- **KN-2 (2026-12-15).** Headless Chrome over CDP, a fresh profile, signed
  up through the stage UI: the service worker controlled the page; with the
  network cut (`Network.emulateNetworkConditions offline`), a reload showed
  the page and the offline icon; text typed offline survived a reload; on
  reconnect it reached the server. Meanwhile a second writer (an MCP agent
  connection, `append_blocks`) added a paragraph to the same page: after
  reconnect the server and the browser both held the online text, the
  offline text and the other writer's paragraph, with one seed root (no
  duplicated root block).
- **KN-3 (2026-12-15).** Headless Chrome, network cut with CDP: on Home,
  "Add a page" opened a new page at a client `pg_` id; typing "Made
  offline" into its title; the server had no such page while offline; on
  reconnect the page reached the server with that id and, a few seconds
  later (the rename op follows the create), the title "Made offline".
- **KN-4 (2026-12-15).** Headless Chrome, signed in, a page opened and
  edited: four `keeper:<usr>:*` databases and both SW caches present. The
  first sign-out check (after #56) found the outbox and offline-set
  databases and the registry key recreated by a runner after the wipe; #57
  halts local writes before it. After #57: sign-out leaves **no**
  `keeper:<usr>` database, no offline `localStorage` key, and the pages
  cache holds only `/login` (re-cached on the way out, no one's data). A
  second account in the same browser saw nothing of the first, also when
  opening the first account's page URL.

## Departures from the design

- **KN-1 — `ensureSeeded` uses the deterministic seed too.** The design names
  `seedDoc`; the lazy seed of a page still at `seq` 0 (`ensureSeeded`, used
  by `POST …/pages/{id}/seed` and by appends to an unseeded page) builds the same
  `seedUpdateForPage` bytes, so a page whose create-time seed failed still
  ends with one root when a browser's offline seed arrives.
- **KN-1 — the seed is built from the server schema in both places.**
  `@saas/blocks/seed` builds a headless `BlockNoteEditor` from
  `keeperServerSchema` (stub renders, no DOM, no React) rather than from the
  app's React schema, so the browser imports the very module the server
  runs. The two schemas are already asserted identical (KB-1 parity test).
- **KN-1 — the seed bytes are pinned.** `tests/blocks/src/seed.test.ts` pins
  the bytes for one page id, and bundles `seed.ts` for workerd and for the
  browser with esbuild and compares their output with Node's. A change that
  fails the pin is breaking (a cached app and the server would write
  different content under the same Yjs ids) and must not be re-pinned.
- **KN-1 — a client id clash is a generic 409.** `conflict`, message "This
  page id is already in use", no details, the same body whether the id is
  held in this workspace (another parent or title, a trashed page, a
  non-`page` kind) or in another. A replay ignores `afterId` and `icon`, and
  writes no audit event.
- **KN-1 — `@saas/contracts/pages` exports `isClientPageId` /
  `CLIENT_PAGE_ID_PATTERN`**, so the server and the outbox (KN-3) share the
  rule; `@saas/db`'s `createPage` reports a taken id as
  `conflict` on `page`.
- **KN-1 — "a member without access to the parent".** Keeper has no
  page-level grants yet (keeper-sharing); parent access today is workspace
  authorization, agent confinement and the parent being a live page of the
  workspace. Those are what the tests exercise; a client id changes none of
  them.

## KN-2 — the spike (risk KN-B)

Production build (`next build` + OpenNext), served locally by `wrangler dev`
on the built worker, with a proxy answering `/w/x/p/pg_bbbb` with the HTML of
`/w/x/p/pg_aaaa`: the app hydrated with no console errors and the address
stayed `/w/x/p/pg_bbbb`; `usePathname()` gave `/w/x/p/pg_bbbb`, while
`useParams()` gave `{ workspace: "x", pageId: "pg_aaaa" }` and the page
route's server-passed `pageId` prop is `pg_aaaa` (it is in the RSC payload).
**Result: the cached document of another address of the same route works, if
the client reads its ids from the address.** Chosen: the frame and the page
screen read the workspace slug and page id from the pathname; the worker
falls back to any cached document of the same shape (page for page, Home for
Home), and precaches the shells `/w/_/home` and `/w/_/p/_` at install so the
first offline visit has one. The per-URL-only fallback was not needed.
Checked again with the real worker in headless Chrome (origin down, API
unreachable): `/w/acme/p/pg_neververisited` booted from the `/w/_/p/_`
shell at its own address, the frame hydrated, no exceptions.

## Departures from the design (KN-2)

- **The persisted query cache moved forward from KN-4, narrowed.** Without
  it nothing paints offline (the frame waits on workspaces, the page on its
  record). KN-2 persists workspaces, profile, page records, tree children,
  favourites and recents for 7 days into `keeper:<usr>:query-cache` (one
  database per person, not per person and workspace), and restores it only
  for the token it was seen with. KN-4 keeps the offline set and the rest.
- **The wipe on sign-out moved forward from KN-4.** Sign-out deletes every
  `keeper:<usr>:*` database, so KN-2 leaves no one's data behind. The service
  worker's caches hold no user data and are kept.
- **Navigations are stale-while-revalidate, not network-first.** The cached
  document is this build's (a document is stored only if its HTML names the
  worker's build), so it is always consistent with the precached chunks; a
  new deploy is picked up when its worker takes over at the next load.
- **Precache is the boot set, not all of `/_next/static`.** 2.6 MB (root
  chunks, every offline route, the page editor) of 13 MB; the rest (Shiki
  languages, Mermaid, locales) is cached first-use.
- **Pages closed with unsent changes are sent by the frame.** A
  `localStorage` list per person and workspace (`<prefix>.unsent.<usr>.<org>`)
  is sent on `online` without an editor (`flushLocalDoc`). A refusal takes the
  page off the list and leaves its copy on the device; KN-4's "Unsynced
  changes" will list it.
- **The page's "Saving… / Saved" text is gone**: the top bar's indicator
  (offline icon, a spinner after 1.2 s of waiting changes, nothing) replaces it.
- **doc-sync** gained `queueUpdate` (an earlier session's edits), `retryNow`
  (on `online`), `onSyncState` and `onAcknowledged`, and `isNetworkError`.

## Departures from the design (KN-3)

- **No `row.values` op.** Database cell edits need keeper-databases' values
  route, which does not exist yet; the outbox ships the page ops only
  (`page.create`, `page.update`, `page.move`, `favorite.put`/`delete`,
  `page.trash`/`restore`). The contract's goal names cell edits; adding the
  op is one more `kind` in `outbox.ts` and `page-cache.ts` when the route
  lands.
- **Every tree action goes through the outbox, online too.** The design
  says "every mutation that is not a document save"; the app does exactly
  that rather than only offline, so ordering holds across a reconnect (an
  online rename never overtakes an offline create of the same page). Online,
  an op is sent as soon as it is stored, so it costs one IndexedDB write.
  "Delete for good" (purge) stays a direct call: it is only offered for a
  page in the trash and needs the server's yes first.
- **`page.move` is its own kind**, not a `page.update` with `parentId`, so
  dependents can be found (a move into a page whose create was refused fails
  with it) and a refused move snaps back to the parent it left.
- **Rollback is by op, then the server's word.** Rather than snapshotting the
  whole cache per op (later ops would be lost when an earlier one is
  rolled back), each refused op is undone by kind (a created page leaves the
  tree; a rename gets the values it replaced, kept in the op's `context`;
  a move goes back to its old parent), then the workspace's page queries
  are refetched and the ops still waiting are laid over the answer again.
  The same re-laying happens on every refetch and on a restore of the
  persisted cache, so a waiting change never flickers away.
- **Which refusals take later ops with them.** A refused `page.create` (any
  4xx) or any op answered 404 marks its page dead: later ops on that page,
  pages created under it (transitively) and moves into it are dropped with
  it, and the one toast says how many ("Couldn't create 'Trip plan' or 2
  changes after it"). 403, 409 and 422 on other ops drop that op alone.
  401 drops nothing: sending stops until the session's client changes.
- **Retry timing.** Back-off is 1, 2, 5, 15, then 30 s (the task brief),
  not "1 s doubling to 30 s". Nothing is attempted while `navigator.onLine`
  is false; the `online` event sends at once.
- **A page made on this device waits for its create.** Its record query,
  its document load and doc-sync's saves call `awaitPageCreated` first (the
  server would answer 404 until the create lands and doc-sync would stop);
  offline, the document load and saves fail at once like a network error, so
  the device's seeded copy opens. Pages closed with unsent edits wait the
  same way before `flushLocalDoc`.
- **The device copy is seeded at create, online too**, with
  `seedUpdateForPage` (imported on demand; the chunk is added to the service
  worker's precache). `acked` is left empty, so the first save sends the
  whole document; the seed half merges with the server's identical seed as a
  no-op, which also covers a server whose create-time seed failed.
- **Without the Web Locks API** the outbox locks within the tab only; two
  tabs may then both send an op, and its Idempotency-Key makes the second a
  replay. With IndexedDB refused (some private windows) ops are kept in
  memory: sent in order, not kept past the tab.
- **The sign-out wipe** already deletes `keeper:<usr>:<org>` with every
  other `keeper:<usr>:*` database (KN-2's `wipeLocalData`), where
  `indexedDB.databases()` exists. Where it does not (Firefox before 126) the
  outbox database was left behind; KN-4's registry of database names closes
  that gap.
- **Another tab's refusal** is toasted and rolled back in the tab that sent
  it; other tabs show the server's word at their next refetch.
- **A refused rename names the page as typed.** The page title is previewed
  in the cache as it is typed, so the toast says "Couldn't rename 'Day
  one'" (the new title) and the rollback's own patch restores the typed
  title; the refetch that follows every rollback brings the server's title
  back. The sidebar's inline rename has no preview and restores directly.

## Departures from the design (KN-4)

- **The offline set and unsynced changes live in their own database**,
  `keeper:<usr>:<org>:offline` (stores `offline-set`, `unsynced`), not as
  stores of the outbox's `keeper:<usr>:<org>`: adding stores there needs a
  version bump, and a tab still on the previous build would then fail to
  open its outbox (`VersionError`) and fall back to memory.
- **"Opened in the last 14 days" is this device's opens and the server's
  recents.** The device records each open (`noteOpened` when the editor
  opens a page, and a page made here); the background task also reads
  `GET …/recents?limit=100` (the route's maximum) for opens on other devices.
- **Page records are not fetched one by one.** `GET …/pages/{id}` records a
  visit (it feeds recents), so a background fetch would make every favourite
  "recently visited". The task builds `qk.page` records from the recents and
  favourites lists instead, the breadcrumb from what the cache knows (empty
  when an ancestor is unknown), written stale (`dataUpdatedAt` 0) so opening
  the page online asks the server, which records the visit as before.
  Ancestors' records are not fetched separately (design §4 "their
  ancestors' records"): the breadcrumb carries their titles.
- **Ranking under the cap**: pages with unsent changes (always kept, and
  counted), then favourites, then most recently opened; a page open in an
  editor is never evicted. Size is the encoded Yjs state of the device copy
  after a fetch (`encodeStateAsUpdate(doc).byteLength`); y-indexeddb's stored
  updates can be up to ~500 uncompacted updates larger. Pages never fetched
  count as 0 bytes until the next pass measures them.
- **When it runs**: 5 s after the frame mounts, every 10 minutes, and on
  `online`; one document at a time, each after `requestIdleCallback` (a
  200 ms timeout in Safari). Paused while offline, on `saveData`, on a
  network error, on 401, and for `Retry-After` (60 s when absent) on a 429
  (also on the lists). A 404/403 for a page drops it and its copy unless it
  has unsent changes. Freshness is the page's `updatedAt` (a document save
  bumps it).
- **What counts as refused** (Unsynced changes): `forbidden`, `not_found`,
  `page_in_trash`, `schema_too_new`, `doc_too_large`, from the editor's
  doc-sync or the frame's sender of closed pages. A 401 is not: the sender
  used to drop the page from its unsent list on any non-network error; it now
  keeps it on a 401 and stops. A later acknowledged save of the same page
  (access came back) clears its entry. A page create the outbox saw refused
  is listed when its device copy holds text.
- **The list is reachable from the top bar** as well as Settings → My
  account: when nothing else is showing and something is unsynced, a cloud
  with a mark opens it.
- **The Markdown converter** builds an unmounted BlockNote editor from the
  app's schema and converts `yXmlFragmentToBlocks` with
  `blocksToMarkdownLossy`; the page title is added as a `#` heading. Its chunk
  loads on demand (not in the service worker's precache), so an export made
  offline needs it to have been loaded once.
- **The wipe** closes this tab's open device copies first and binds no new
  ones after (nothing is written back), deletes the union of the registry
  (`localStorage` `keeper:<usr>:databases`, written before each database is
  opened) and `indexedDB.databases()`, removes `<prefix>.offline-account`,
  `<prefix>.unsent.<usr>.*` and `keeper:<usr>:*` keys, and deletes the
  `keeper-pages-*` caches from the page (`caches.delete`; no message to the
  worker is needed). Signing in as someone else without signing out deletes
  nothing (design §5 says it may); storage names keep the two apart.
- **Sidebar rows**: offline, a page whose document is not recorded as held
  shows faint. Pages held on the device before KN-4 (no offline-set record
  yet) show faint until opened or fetched once, but still open.

## KN-4 — checked before merge

Jest (`tests/web-console-next`, fake-indexeddb, injected timers):
selection by window, favourites and caps (200 pages, 50 MB), never evicting
unsent or open pages, docs to fetch; the background task settling, fetching
one at a time after idleness, pausing offline/on saveData/on a network
error, waiting out a 429's `Retry-After`, dropping a 404 page, evicting by
size after fetching; stale page records without a visit; the unsynced
list, refusal classes, Markdown export plumbing (converter mocked); the
registry-driven wipe with `indexedDB.databases()` removed (every database of
the person gone, the other person's kept, keys and `keeper-pages-*` caches
removed, nothing written back after); second-account naming isolation.
The stage checks (a real network cut, sign-out in devtools, a second
account) are pending deploy.

## KN-3 — checked before merge

`next dev` (port 3019) against the stage edge, a throwaway `…@example.com`
account, offline simulated in the page (`navigator.onLine` false and an
`offline` event; the in-app browser has no network throttling, so requests
were not actually cut). Offline: a new page (opened at once from its seeded
device copy, text typed into it), a sub-page under it, both renamed, the
first moved under an existing page: five ops in the outbox in that order,
nothing sent. Back online: all five reached stage in order (tree: Online
page › Trip plan › Day 1, titles right), and the offline text was in the
page's one root block (`seed-<12 hex>`). A rename made offline of a page
trashed meanwhile on the server answered 409 `page_in_trash`: one toast
("Couldn't rename …"), the title back to the server's, the page shown in
the trash. Restore and favourite went through the outbox online. A real
network cut, a reload while offline and two tabs remain for the stage
check after deploy.

## Departures from the design (KN-5)

- **The icons are committed, not generated at build.** The design says
  "generated from the mark into `public/icons/` at build"; `scripts/icons.mjs`
  (sharp, a devDependency of the app, already in the lockfile through Next)
  writes them once and the PNGs are in git, so the deploy needs no
  rasterizer. "any" icons are the mark (dark rounded square, white M,
  transparent corners); the maskable 512 and the 180 apple-touch-icon are
  full bleed with the M well inside the safe zone.
- **The manifest is named from the runtime config**: `name` and
  `short_name` are `appName(config)` ("Memorize" on stage and prod), as the
  route already did; `<meta name="application-name">` is unchanged and still
  what the deploy smoke greps.
- **One `theme_color` in the manifest** (`#ffffff`); the per-scheme pair is
  the layout's two `<meta name="theme-color" media=…>` tags, which were
  already there. No iOS splash images: iOS uses the background colour.
- **The service worker precaches `/` too**, beside the `/w/_/home` and
  `/w/_/p/_` shells: it is the installed app's `start_url`, and the "app"
  shape has no same-shape fallback, so without it a first offline launch
  would show `/offline.html`.
- **iOS sheet only in Safari.** The row shows for Safari on iPhone and iPad
  (an iPad asking for the desktop site included) outside the installed app;
  Chrome, Firefox and Edge on iOS get no row.
- **Shortcuts are carried by the root.** `/?action=new-page|search` reaches
  the root redirect, which adds the action to the workspace it opens; the
  frame does it once (a new page through the outbox, so offline too; quick
  find) and takes it out of the address. Signed out, the landing shows and
  the action is dropped.
- **Update checks.** Besides the browser's own check on navigation, the app
  calls `registration.update()` when a tab becomes visible and hourly, so a
  long-open tab hears of a deploy. The toast stays until Reload or a swipe.
- **Toasts gained an optional action and `persistent`** (`components/ui/toast.tsx`),
  for Reload.

## KN-5 — checked before merge

Production build (`next build` + OpenNext + `sw-manifest.mjs`) under
`wrangler dev` on 127.0.0.1:8788, headless Chrome over CDP with a fresh
profile. `Page.getAppManifest`: no errors, name "Memorize", `start_url`
`/?source=pwa`, `id` `/`, standalone, 3 icons, 2 shortcuts.
`Page.getInstallabilityErrors`: none. The worker's caches held the four
icons, the manifest and the `/` shell; with the network cut
(`Network.emulateNetworkConditions offline`) `/?source=pwa` opened from
the cache. With `sw-manifest.js` changed under the running page (a
simulated deploy) and `registration.update()`, the toast "A new version of
Memorize is ready · Reload" appeared with a waiting worker; Reload reloaded
the page once, the new worker in control, no waiting worker and no further
reload. Lighthouse 12 has no PWA category, so the CDP checks stand in for
it. Installing on Android and macOS Chrome, the Install app row and its
prompt (behind sign-in; not exercised headless), and iOS Add to Home Screen
remain for real devices on stage.
## Departures from the design (KN-6)

- **No native notifications.** Design §8 polls keeper-collab's inbox; that
  inbox does not exist yet, so KN-6 ships none. They belong to whichever task
  lands after the inbox.
- **The remote page gets no IPC at all**, not a capability limited to the
  app's origin: no window is named by any capability
  (`app.security.capabilities: []`), no command is registered,
  `withGlobalTauri` is off. Nothing the page needs is native: deep links and
  the shortcut are handled in Rust, and the quick note closes by navigating
  to `/quick-note/done`, which the shell intercepts (`on_navigation`) and
  answers by closing its window. Strictly less than the brief's
  "`remote.urls` limited to the app origin".
  **Superseded by keeper-meetings KG-11:** native recording needs the page to
  start and stop capture and receive chunks, so the shell now grants exactly
  the brief's shape, and no more: one capability (`keeper-audio`, added at
  start in `src-tauri/src/lib.rs`) for the main window, `remote.urls` = the
  build's app origin only, `local: false`, granting the seven `audio_*`
  commands (declared to the ACL in `build.rs`) and
  `core:event:allow-listen`/`allow-unlisten` — no fs, shell, http or other
  plugin, no `emit`. `withGlobalTauri` stays off; the page invokes through
  `__TAURI_INTERNALS__`. The quick-note window still gets nothing. See
  keeper-meetings IMPLEMENTATION-STATUS and `apps/desktop/README.md`.
- **Detection** reads `window.__TAURI_INTERNALS__` (Tauri 2 injects it into
  every page) or `window.__KEEPER_DESKTOP__` (the shell's own initialization
  script); `window.__TAURI__` also counts, but is absent with
  `withGlobalTauri` off.
- **The quick note's text goes into the seed paragraph.** Its device copy is
  seeded (KN-1) and the first line written into the seed's paragraph, each
  further line a paragraph after it (raw Yjs in BlockNote's shape, attributes
  copied from the seed's paragraph); a merge with the server's seed is one
  root. The page is listed as unsent (KN-2's registry); the quick-note window
  sends the create and the text itself when online (up to 6 s), else the
  next app window that is online sends them (its outbox re-reads the store,
  `useSendUnsentDocs` on load and `online`).
- **The quick note's workspace** is this device's last-opened one, then the
  profile's `lastOrgSlug`, then the oldest (the reverse of the landing's
  order: a quick note follows the window the person was just in).
- **An open main window does not refresh its tree** when a quick note lands;
  the new page shows at the next refetch of the tree (navigation, reload).
- **`/quick-note` in the service worker**: an "app" shape, fetched at install
  with the shells, and its chunks in the precache, so the shortcut works
  offline the first time.
- **apps/desktop is neither an Orun component nor a pnpm package**: no
  `component.yaml`, no `package.json`, so the lockfile, turbo and every orun
  lane are untouched. The Tauri CLI is pinned in the workflow
  (`@tauri-apps/cli` 2.13.1), `tauri-action` by commit (action-v1.0.0).
- **`Cargo.lock` is not committed**: KN-6 was written without a Rust
  toolchain; `cargo check` has not run locally. The tagged CI run is the
  first compile.
- **Identifier `ai.sourceplane.memorize`**: the brand config has no product
  domain (`.rebrand/values.json` `productdomain` is empty). Settle it before
  KN-7: signing and the WebView's data directory hang on it.
- **Window links to other sites** open in the window; no "open in browser"
  without giving the page IPC. (KG-11's capability does not reach another
  site the window navigates to: its `remote.urls` is the app's origin only.)

# keeper-offline (KN) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KN1 — offline on the web | KN-1 (client page ids, deterministic seed) merged; KN-2 (service worker, local documents, indicator) in review; KN-3 (the outbox) in review; KN-4 not started | KN-1: #53; KN-2: #54; KN-3: pending |
| KN2 — install it | KN-5 (manifest, icons, Install app, update prompt) in review | KN-5: pending |
| KN3 — the desktop app | | |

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
  outbox database is left behind; it is per person, so nobody else reads it.
- **Another tab's refusal** is toasted and rolled back in the tab that sent
  it; other tabs show the server's word at their next refetch.
- **A refused rename names the page as typed.** The page title is previewed
  in the cache as it is typed, so the toast says "Couldn't rename 'Day
  one'" (the new title) and the rollback's own patch restores the typed
  title; the refetch that follows every rollback brings the server's title
  back. The sidebar's inline rename has no preview and restores directly.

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

# keeper-offline (KN) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KN1 — offline on the web | KN-1 (client page ids, deterministic seed) in review; KN-2 (service worker, local documents, indicator) in review; KN-3, KN-4 not started | KN-1: #53; KN-2: pending |
| KN2 — install it | | |
| KN3 — the desktop app | | |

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

# keeper-offline (KN) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KN1 — offline on the web | KN-1 (client page ids, deterministic seed) in review; KN-2–KN-4 not started | KN-1: pending |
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

# keeper-phones (KZ) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KZ1 — the phone's frame on the web | KZ-1 and KZ-2 landed | #281, #282 |
| KZ2 — reading and lists on the web | KZ-3 and KZ-4 landed | #283, KZ-4's |
| KZ3 — the editor trial | not started | |
| KZ4 — the native apps | not started | |

## KZ-2 as built

- **The frame** (`components/app/app-frame.tsx`): under 768px the sidebar lies
  under the page. `components/phone/use-side-menu.ts` moves the page, the menu
  and the veil by inline styles; React hears only of open and closed. The
  rules are plain functions with tests: `lib/phone/pull.ts`, `spring.ts`,
  `places.ts`. `ui/sheet.tsx` and `app/tab-bar.tsx` are gone.
- **The pull** is for a touch only. It does not start on something that
  scrolls sideways, in a text being written, in the outer 24px, or inside
  `[data-no-pull]`: put that on anything new that a finger drags.
- **The foot** (`components/phone/foot.tsx`, `place-nav.tsx`). A screen with a
  bar of its own at the bottom calls `useHideFoot()`.
- **Browser tests** (`browser-tests/phone`, `.github/workflows/phone.yml`):
  the built app against a made-up API, with its own npm lockfile, outside the
  pnpm workspace. The pictures it takes are an artifact of the run. Chromium
  gets real touches; for WebKit the pointer events are made, so the browser's
  own scrolling against the pull is only tested in Chromium.
- **Not tested:** a real phone, and the app's shell (built from `apps/desktop`), which
  loads the same website.

## KZ-3 as built

- `components/pages/heading-rail.tsx`, with its rules in
  `lib/phone/headings.ts`. It reads the headings from the page as shown, not
  from the document, so what a closed toggle or the other notes of a meeting
  hide has no line. It never writes to the document: the highlighter is an
  animation on the element.
- From three headings up, on phones and wide screens. When they would lie
  closer than 9px, level 3 goes first, then level 2, then every second one.
- On a phone it goes while writing, as the foot does.
- **Not there:** on a database, on an old version being looked at, and on the
  public site of a page.
- A test reads `globals.css` for colours written the wrong way
  (`rgb(var(--foreground))`, which is no colour at all).

## KZ-4 as built

- All pages under 768px is a list (`components/library/phone-list.tsx`) by the
  day of the last edit; wide screens keep the table. `components/phone/
  swipe-row.tsx` slides a row aside for Favorite and Trash; Trash has Undo.
- The two buttons are in the page all the time, so a screen reader and the
  keyboard reach them without a swipe. **Select** shows checkboxes, for
  several pages at once.
- A slide to the right from rest is the page's: the side menu.
- **Departure:** Home keeps its rows without a swipe. A page there is one just
  opened, and its star and its trash are one tap further, on the page.

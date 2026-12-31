# keeper-phones (KZ) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KZ1 — the phone's frame on the web | KZ-1 and KZ-2 landed | #281, #282 |
| KZ2 — reading and lists on the web | not started | |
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

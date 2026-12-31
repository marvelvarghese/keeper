# keeper-phones (KZ) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KZ1 — the phone's frame on the web | KZ-1 and KZ-2 landed | #281, #282 |
| KZ2 — reading and lists on the web | KZ-3 and KZ-4 landed | #283, #284 |
| KZ3 — the editor trial | built, KZ-5 to KZ-8; real phones next | #285 to #288 |
| KZ4 — the native apps | the frame (KZ-9, KZ-10); the rest is not cut yet | #289, #290 |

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

## KZ-5 as built

- `native/keeper-doc`, a Rust crate on `yrs`, called from Kotlin
  (`apps/android/document`) and Swift (`apps/ios/KeeperDocument`) through
  UniFFI. `native/README.md` has the rule it keeps to and how it is tested.
- It reads every block of schema version 9 and changes the text of nine of
  them, and a to-do's tick. A block it does not know is shown by its kind and
  left alone; a page written by a newer schema is only read.
- Held to the website from both sides: 22 edits, among them inside styles and
  links, over a mention, in Malayalam and across an emoji of eight units, are
  taken in by BlockNote, and nothing but the edit is different.
- `.github/workflows/native.yml` runs it from Rust, Kotlin and Swift.
- **Not there yet:** styles, new blocks, splitting and joining them (KZ-6), and
  any screen. No phone has run it.

## KZ-6 as built

- `native/keeper-doc/src/blocks.rs`: Return, Backspace at the start, turning a
  block into another kind, a new block, taking one out; styles; undo and redo
  of what was done on this phone only.
- Yjs moves nothing, so what goes elsewhere is copied, whole: each style and
  each property as it is in the document, known here or not.
- **Departures from the website's editor:** Return in a line that has others
  inside it makes the new line the first of those, instead of moving them;
  a mention cannot be turned into code, which would lose it.
- 21 more edits in the fixtures, read back by BlockNote.

## KZ-7 as built

- `apps/android/app`, id `ai.sourceplane.keeper.trial`: one text field for each
  block. It opens the sample page (the fixtures, kept on the phone) or, signed
  in, a page of stage. It never talks to prod.
- `Editor.kt` finds what the keyboard did by comparing the field's text before
  and after, with the caret to tell which of two same letters was typed.
- A keyboard says nothing when Backspace is pressed before the first letter, so
  each field starts with a zero-width mark; it is never in the document.
- While a word is being composed the field is left alone: Malayalam, Hindi and
  Japanese keyboards need that. **Not tried yet:** those keyboards, on a phone.
- The debug build of each run is kept on GitHub as `keeper-trial-android`.

## KZ-8 as built

- `apps/ios/Trial/KeeperTrial.xcodeproj`, id `ai.sourceplane.keeper.trial`: one
  text view for each block, on iOS 17 and later. Run
  `apps/ios/scripts/document.sh` once before opening it.
- `Editor.swift` is Android's `Editor.kt` again, with the same tests: a change
  to one belongs in both.
- A mention is an attachment in the text, so the caret steps over it as one
  letter. The text view tells of a Backspace before the first letter by itself.
- The text view's own undo is off: the page's undo is the only one.
- What is typed in the moment before the caret reaches a new line goes to that
  line, on both phones. iOS also gives letters to a field after the caret has
  left it, so on the iPhone the caret does not leave: with Return the field
  goes down with it and the line above gets a new one (`EditorModel.trade`,
  KZ-9). The text can still not be selected across blocks: one text view for
  the whole page would give both, and is the next thing to weigh.
- SwiftUI can draw a field in the middle of a key press. A field whose words
  are not the last ones it told of is left alone, or a fast typist loses letters.
  It can also draw one again with an older block: what is drawn is read from the
  editor at that moment, or the first letter after Return is lost.
- **Not tried yet:** a real iPhone, and Malayalam, Hindi and Japanese keyboards.

## KZ-9 as built

- `keeper.frame` holds the numbers of the pull, the rows and the button, the
  same as the website's `lib/phone`, with tests that need no phone.
- `Source` is either stage's API or `Sample`: invented pages, so the app can be
  tried, and is tested, without an account.
- The app keeps nothing between two starts yet, the session included.
- **Said, not built:** Ask (it says it is on the website), recording,
  databases, comments, share, settings, a copy of the pages on the phone.

## KZ-10 as built

- `KeeperFrame` is Android's `keeper.frame` again, with the same tests.
- The pull is one recognizer on the window: a press on a button ends where a
  pull begins, and the rows' own slide, which is the system's, keeps the left.
- The titles' letters are a fixed bold of Familjen Grotesk, made from the
  website's file (SIL Open Font License, beside it).
- The liquid glass of iOS 26 in the design waits for a newer Xcode on the
  runner; until then the button and the box are plain paper.

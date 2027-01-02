# keeper-phones (KZ) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KZ1 — the phone's frame on the web | KZ-1 and KZ-2 landed | #281, #282 |
| KZ2 — reading and lists on the web | KZ-3 and KZ-4 landed | #283, #284 |
| KZ3 — the editor trial | built, KZ-5 to KZ-8; real phones next | #285 to #288 |
| KZ4 — the native apps | the frame (KZ-9, KZ-10), Ask (KZ-11), the recorder (KZ-12, KZ-13), comments (KZ-14), share (KZ-15), databases (KZ-16), settings (KZ-17), notes without a connection (KZ-18), a recording kept until it is sent (KZ-19), what was left open before a meeting (KZ-22); real phones next | #289 to #299 |
| KZ5 — the website as the apps look | KZ-20 and KZ-21 built | |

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

## KZ-11 as built

- The rules are `keeper.frame`'s `Ask.kt` and `KeeperFrame`'s `Ask.swift`, with
  the same tests: an answer put together from the live connection's messages,
  and its Markdown read into paragraphs. What an answer writes may have been
  told to it by a page, so a link is only its words, a picture its description,
  and nothing in the text can be pressed.
- The answer comes on the conversation's socket, as the website's does. Android
  has no WebSocket of its own: OkHttp is there for this alone.
- One that drops is opened again up to six times; then what the server kept is
  read when the chat is opened.
- A question from a page starts a conversation about that page.
- **Not there:** applying a change an answer proposes (the app says it is on the
  website), choosing a teamspace, saved prompts, opening a source at its line or
  its moment, deleting a chat.
- The sample answers from its titles and says so: no one is asked.
- **Not tested:** against a real server. No session here can sign in to stage.

## KZ-12 as built

- `voice.rs` in `native/keeper-doc`, over the desktop's `keeper-audio`: 16 kHz
  mono Opus in WebM, thirty seconds a file, as the browser and the desktop send.
  `keeper-audio` has a `capture` feature now, on unless asked otherwise: without
  it there is only the encoder, so a phone does not build the desktop's capture.
- libopus is built from source for each phone: with the NDK's cmake toolchain,
  and with `apps/desktop/src-tauri/mobile/cmake` for the iPhone.
- **Not there:** a screen to record with (KZ-13).

## KZ-13 as built

- The rules are `keeper.frame`'s `Record.kt` and `KeeperFrame`'s `Record.swift`,
  with the same tests: the clock, the workspace's rule before the microphone
  opens (one this version does not know is taken as the strictest), why the
  server takes no more, and what to tell the others, in the website's words.
- "Record now" on Meetings makes the meeting, asks the rule, opens the
  microphone and then the meeting's page. A meeting that was refused or
  cancelled before a sound was heard goes to the trash.
- The microphone is the shell app's (KG-13): with the screen locked it goes on,
  on Android as a foreground service with its notification.
- **Changed from the design:** the strip that says it is recording is at the top
  of every screen, not at the foot, so that it never goes away with the foot.
- "Tell others" makes the participants' link and opens the phone's share sheet.
- Chunks go one after the other. Without a connection they wait, and Stop waits
  for them.
- **Not there:** chunks wait in memory, so what had not been sent is lost when
  the app is closed; the calendar; dictation; choosing a template for the notes;
  the words as they are said.
- An iPhone gives no app another app's sound: a call is heard only through the
  speaker.
- **Not tested:** the phone's own microphone, which is only compiled here (the
  sample records a tone), and the calls against a real server.

## KZ-14 as built

- The rules are `keeper.frame`'s `Comments.kt` and `KeeperFrame`'s
  `Comments.swift`, with the same tests: the order of the discussions, names
  and pages read in a comment, a name offered after "@", and what is sent.
- The bubble at the top of a page has a dot while a discussion is open. The one
  over the keyboard says something about the block the caret is in; without a
  block it is about the page's first one, and the box says so.
- An inbox row is read when it is opened, and one from a comment opens the
  comments.
- **Changed from the website:** a picked name stays a name in the box, and only
  what is sent has its id.
- **Not there:** changing or deleting a comment, mentioning a page, a count
  beside each block, going from a comment to its line, sharing a page.
- **Not tested:** against a real server.

## KZ-15 as built

- The rules are `keeper.frame`'s `Share.kt` and `KeeperFrame`'s `Share.swift`,
  with the same tests: the lines of who can open a page, what each can be
  changed to, what a choice does, who is meant by what was typed, and why the
  server refused.
- A closed page is the server's restriction: "No access" for everyone at the
  workspace. What comes from a page above is shown and changed there.
- Publishing says first who will be able to read the page.
- "Send link" and "Send public link" open the phone's share sheet.
- **Not there:** search engines on a published page, inviting a group or an API
  key (they are listed without a name), sharing a meeting with its attendees,
  the invite link that stage answers with.
- The sample's address is an example: nothing is published from it.
- **Not tested:** against a real server.

## KZ-16 as built

- The rules are `keeper.frame`'s `Data.kt` and `KeeperFrame`'s `Data.swift`,
  with the same tests: what a value says, what was typed for one, a board's
  columns, a card's lines, and a month's days.
- Table, board, list and calendar are drawn, each with its view's own filter,
  sorts, properties and grouping. The other kinds say that they are on the
  website.
- A calendar is a month with a dot on each day that has a row, and the chosen
  day's rows under it: a phone has no room for names in the days.
- A row opens as a sheet with every property, and from there as its page. A
  change is shown at once; when the server refuses it, what it has comes back.
- **Not there:** dragging a card or a row, changing a property, an option or a
  view, files, people, relations, a date's end or time (a new date takes them
  away), renaming a row, a database inside a page, and a row's properties on
  its page.
- **Not tested:** against a real server.

## KZ-17 as built

- Settings are behind the gear at the foot of the side menu: the person's name,
  how their own meetings are kept (notes written by themselves, numbers hidden,
  what the others are told), who is in the workspace, the trash, and Sign out.
- A switch moves at once, and moves back when the server refuses it.
- The trash gives a page back. Deleting one for good stays on the website.
- Sign out waits for a recording, and says so when something written has not
  reached the server.
- **Not there:** everything else in the website's dialog, and the app says where
  it is.
- **Not tested:** against a real server.

## KZ-18 as built

- `keeper.editor`'s `Kept.kt` and `KeeperEditor`'s `Kept.swift` hold what stays
  on the phone, by the rules of keeper-offline, with the same tests: the last
  answer to each question, changes that wait, pages with what the server is
  known to have of them, and writing that the server did not take.
- **Files, not SQLite.** `design.md` named GRDB and Room. Nothing here is
  queried: each thing is read whole by its name, so it is a file, written whole
  or not at all, and neither app has a new package.
- A new page is made on the phone, with an id and first bytes of its own.
  `native/keeper-doc`'s `seed` gives the same bytes as the website's
  `seedUpdateForPage`, and its test reads the website's pinned ones. A note's
  lines are written in it there; the server no longer reads them as Markdown,
  so `**bold**` stays as typed, while "- " and the like still make a list.
- A change (new page, trash, put back, favourite, a row's value) waits in its
  order, with an `Idempotency-Key`. Lists show it at once.
- A page is written to the phone each time the typing rests, then sent. When it
  is opened with a connection, the server's comes and the unsent goes in it.
- Favourites and pages opened in the last 14 days are fetched ahead, at most 200.
- What the server refuses for good is in Settings, with its words, to send
  somewhere or delete.
- A small cloud says that there is no connection. The apps try again every ten
  seconds while they are open; nothing is sent while they are closed.
- The session stays: on Android sealed with a key of the phone's Keystore, on
  the iPhone in the Keychain. Neither goes into a backup. When the server ends
  it, the app asks to sign in and keeps what is here. Signing out, or someone
  else signing in, empties it.
- On Android, what is being typed stays when the phone is turned, goes dark or
  gets another look: the app is drawn again where it stands. When the phone does
  start its screen again, as for another language, an unsaved note, comment or
  search comes back.
- **Not there:** starting a recording without a connection, a cap by size,
  adding a row or commenting without a connection.
- **Not tested:** against a real server. The tests have one of their own, with
  real documents, that comes and goes.

## KZ-19 as built

- A recording's chunks are on the phone from the moment they are said until the
  server has them, in the same folder as the rest (`Kept`). An app that is
  closed while it records loses at most the last half minute.
- The next start with a connection sends what is left of it, in its order, and
  then its end, so its transcript is written.
- What the server refuses is not kept: a recording that someone stopped, or that
  a rule forbids, is gone from the phone at once.
- Signing out waits for a recording, and takes the sound with it.
- **Not tested:** against a real server, or with a phone's own microphone.

## KZ-20 as built

- `styles/phone.css` is the phone's look, and holds only under 768px: the
  design's colours, letters (the phone's own; titles in Keeper's), sizes and
  corners. An Android phone gets the design's other corners and a title at the
  left: `lib/phone/platform.ts` puts `data-android` on the page before the
  first paint.
- The header is round buttons over the page. The title comes into it once it
  has gone up under it (`components/app/app-frame.tsx`).
- A screen that a link opened has a way back in place of the menu's button, and
  no Home, Meetings and Ask at its foot, as in the apps
  (`lib/phone/stack.ts`). After a reload it has the menu's button.
- What the design leaves out of sight: a row's menu in the side menu comes with
  a finger kept on it, or by the keyboard; comments, history, favorites and a
  cover are in the page's menu; the order, a section and choosing several are
  behind the button at the top of All pages; "Tomorrow" is under a to-do that is
  slid aside.
- Kept though the design has none: the field to add a to-do, Teamspaces and
  Trash in the side menu.
- **Not as in the apps:** a browser on an iPhone has no haptics, and swiping
  back from the edge is the browser's own.

## KZ-21 as built

- `styles/phone-screens.css` comes after `phone.css`, and like it holds only
  under 768px.
- A dialog comes up as a sheet at the foot and goes down with a finger
  (`components/ui/dialog.tsx`, `components/phone/use-sheet-pull.ts`); what a
  button opens beside itself is a sheet where it holds more than a menu
  (`sheet` on `PopoverContent`). `--keyboard` is how much of the page the
  keyboard covers, for what has to stay over it.
- Search is a whole screen: its field is over an iPhone's keyboard, and at the
  top of an Android phone. With nothing found it offers to ask the notes.
- A new note is a card over the keyboard. Where it goes is on its chip before
  it is saved; the chip opens "Save to".
- Settings is a list, each part a screen with a way back; the inbox is a screen
  with a letter for each person.
- Meetings is a week of seven days, with the chosen day's meetings under it; a
  finger to the side goes to another week. A meeting's page has its transcript
  in the page, and its bar at the foot.
- A database has its views as chips and its rows as the view has them: cards,
  rows of two lines, a month to choose a day in. What narrows and orders it is
  behind the header's button, and New row is at the foot. Timeline, gallery,
  chart and form have the phone's letters and colours, and are otherwise as on
  a wide screen: the design has none of them.
- **Not tested:** on a phone, or signed in to the live site. The browser tests
  run Chromium and WebKit at a phone's size with made-up data.

## KZ-22 as built

- What KE-9 answers, in both apps. The rules without a screen are in
  `KeeperFrame/Before.swift` and `keeper/frame/Before.kt`, tested alike: which
  meeting is next, when and with whom, and the groups in the website's order.
- Home reads the calendar the person connected on the website, from today until
  the end of the third day after, at most once a minute. It shows the next
  meeting with someone else in it, and under it the first of each kind that was
  left open. The phones ask the phone's own calendar for nothing.
- The meeting's page has all of it above its own words until it is recorded.
- Connecting a calendar stays on the website.
- Android: a note saved while the app was sending something else could be taken
  for refused, and land in Settings. The note and its order to be made are now
  written in one step.
- A page that was just made is in the list kept on the phone at once. Before, it
  was missing there if the connection went before the list came again.
- **Not tested:** with a real calendar, or on a real phone. The tests on the
  emulator and the simulator use the sample pages.

## KZ-23 as built

- On a phone the arrows beside the side menu's pages lay over the page while the
  menu was closed: each was set to `visibility: visible`, which shows inside a
  hidden parent, and its `z-index` put it on top. They now take the menu's.
- **Not tested:** on a real phone.

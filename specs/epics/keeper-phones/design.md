# keeper-phones — design

The interactive design is the page "Keeper for iPhone and Android" (31 December
2026), private to the owner. Part 1 is the website under 768px, part 2 the
native apps.

## Part 1: the website on a phone

Under 768px only. From 768px up the sidebar, the card and the top bar stay as
KP-17 left them.

### The side menu

- The sidebar lies under the page. The page is a card that moves aside: at most
  82.5% of the width and 360px. No second copy of the sidebar, no dialog.
- A touch that pulls right on the page moves the card with the finger; its
  corners round and a line and a soft shadow mark its edge. Let go past half
  way, or faster than 350px a second, and it goes on; otherwise it comes back.
  The spring (response 0.42, damping 0.88) takes the finger's speed and can be
  caught again.
- Not on something that scrolls sideways, not from the outer 24px in a browser
  (its own back), not while writing.
- Closing: pull left, tap the page, Escape. The page cannot be used while the
  menu is open; the focus goes into the menu and back to what opened it.
- Home, Meetings and Chat are not in it on a phone: they are at the bottom. All
  the rest stays.

### The foot

A row over the page's lower edge, where the tab bar was:

| Screen | One button | The box | Main button |
|---|---|---|---|
| Home | yes | Write anything | New meeting |
| Meetings | yes | | Record now |
| All pages | yes | | New page |
| A page | yes | Ask about this page | New note |
| A meeting's page | the meeting's own bar instead; Back is in the top bar | | |
| Ask | beside its question field | | |

- The one button: part 2, "Home, Meetings and Ask, from the bottom".
- On a page the foot steps away while reading down and returns on reading up.
- It is hidden while writing, so nothing stands between the text and the
  keyboard.
- The box opens New note (KP-10), which has Write and Ask on a phone: the same
  words can be saved or asked.

### Headings at the edge

- A page with three headings or more has a line for each at its right edge; the
  one being read is longer and in ink.
- A thumb sliding along them shows the headings' names and moves the page. With
  a mouse, pointing at them shows the names and a click goes there. For a
  screen reader it is a list of links.
- Where a jump lands, the highlighter crosses the heading once.

### Lists

- All pages on a phone is a list, not a table: icon, title, section and time,
  grouped by when it was edited. A swipe to the left shows Favorite and Trash;
  Trash has Undo.

### Movement

Every movement ends at once under Reduce Motion.

## Part 2: the native apps

Design: the interactive page "Keeper for iPhone and Android", 31 December 2026. Read against marvelvarghese/keeper, main at dbe2781 (24 December 2026). Lines marked (proposed) are suggestions the owner has not confirmed.

### What the owner asked for
A modern app for a lot of notes and documents, that looks and moves like the Claude app, side menu included, native on iPhone and Android. Keeper keeps its own look: no Claude name, logo, colours or artwork.

### Rules
- Two apps: Swift with SwiftUI, Kotlin with Jetpack Compose. Same features, words, colours and order. Each phone's own navigation gestures, sheets, menus, text fields and share sheet.
- Use the system's part first. Drawn by hand: the side menu's movement, the box at the bottom, the heading rail, the highlighter sweep.
- Yellow means one thing: look here. It marks what is new, what is suggested, and the line you were brought to. Never decoration.
- Red only for recording, late and destructive.
- Every screen has loaded, loading, empty, offline and failed.
- Little text. One line of help at most, and only where nothing else explains it.

### Look
Taken from apps/web-console-next/src/styles/globals.css, so the website and the apps match.

| Name | Light | Dark | Use |
|---|---|---|---|
| bg | #FFFFFF | #181720 | the page |
| side | #F4F4F8 | #1E1D28 | side menu, cards, callouts |
| ink | #1C1B2E | #E9E8F2 | text, main buttons |
| muted | #5C5A72 | #A9A7BF | second line |
| line | #EAE9F1 | white 9% | hairlines |
| selected | #EFEFF5 | white 9% | chips, quiet buttons |
| mark | #FAEFA6 | #FAEFA6 at 24% | the highlighter |
| red | #CD2B31 | #FF6369 | recording, delete |
| violet | #3F3B7D | #A5A0E6 | links, mentions, today |

- Letters: Familjen Grotesk (SIL Open Font License, bundled) for titles and headings: 34/37 bold, 24/29, 19/24. Everything else in the system font: 17 body with 26 line height, 16, 15, 14. All sizes follow the phone's text size, up to the largest.
- Icons: Lucide, as the website uses. 22 in rows, 20 in tiles.
- Corners: 50% round buttons, 27 for the box, 20 for cards, 12 for tiles. Android: 20 for the box, 18 for buttons.
- Page column: 22 at each side. Touch targets at least 44 pt / 48 dp.

### Places
1. **Side menu.** Workspace name at the top, search beside it. Inbox (unread), All pages. Home, Meetings and Ask are not here: the owner moved them to the bottom on 31 December 2026. Favorites. Pages, one group per teamspace or top page, opened and closed in place. At the foot: you (opens Settings) and New page. Hold New page for templates (proposed; not drawn).
2. **Home.** Date, greeting, one or two sentences on today, the next meeting, to do today, recent pages. The box at the bottom.
3. **All pages.** Title, Show: All, Pages, Meetings, Mine. Grouped by when. Sort in the menu. Swipe a row left: favorite, trash. Hold a row: its menu.
4. **Page.** Cover, icon, title, one line of facts, blocks. Heading rail at the right edge when there are three headings or more. At the foot: Ask about this page, and a pencil. Both step away while you read down and return when you read up.
5. **Writing.** Tap any words and the caret lands there. A bar over the keyboard: add a block, text style, to-do, list, mention, this block, hide keyboard. Add and Style take the keyboard's place at the same height, so nothing jumps. "/" on an empty line opens Add. Undo and Done at the top.
6. **Search.** Over everything. Recent pages first, then results as you type, each with the words that matched. All, Pages, Meetings. No match offers Ask with the same words.
7. **Ask.** Question, what it is reading, the answer as it arrives, its sources. A source opens the page at its line. A change it proposes waits for Add it or Not now. Scope: this page, everything, a teamspace. Earlier chats.
8. **Meetings.** The week, the day's meetings, the ones waiting for notes. Record now.
9. **A meeting.** Enhanced, My notes, Transcript. A dark bar at the foot: Record, then time, level and Stop, then "Writing the notes", then the notes arrive line by line.
10. **Database.** Board, Table, List, Calendar. Gallery, timeline, chart and form open in the same frame later. A row opens as a sheet, then as a page.
11. **Inbox.** Unread, All. Opens the page at the comment.
12. **Settings.** You, then the workspace. Same sections as the website's dialog. Trash at the end.
13. **First open.** Email with an eight digit code, Google, GitHub when the server lists it, single sign-on. The code fills from Mail or the keyboard's suggestion.
14. Sheets: share and publish, comments, history, contents, move to, export, a row.

### Home, Meetings and Ask, from the bottom
The owner, 31 December 2026: the three belong at the bottom, not as a big bar, simpler, "most of the time it's hidden and it's shown only when needed". It is **one button**; it can still change.

- They show on Home, Meetings, Ask, All pages, Inbox, Settings and on a page opened from the side menu. A page opened from inside another place has Back instead. A yellow dot on Meetings means a recording waits for notes. Tapping the place you are in scrolls to its top. Changing place slides the content 54 towards you, spring 0.40 / 0.92, and the row at the bottom stays still. Never shown while writing or recording.
- A 54 circle at the left of the box, with the icon of the place you are in. Tap: it opens to the full row in 0.44 s with a slight overshoot and shows three icons with names; the box and the main button fade out under it. Choose, tap elsewhere or scroll, and it closes. Press and slide: it opens under the thumb, the name below the thumb fills with ink, letting go chooses it. Haptics: light on opening, selection on each name.

SwiftUI: a view of our own over the page, not `TabView`; one `GlassEffectContainer` so the button and the row melt into each other on iOS 26. Compose: `SharedTransitionLayout`, or an animated width. Android back closes the open button first.

### The side menu's movement
- A pull to the right anywhere on a page that came from the menu moves the page 1:1 with the finger, to 322 of 390 (82.5% of the width, at most 360). Not inside something that scrolls sideways until it is at its start, and not while writing.
- The page's corners grow to 46 (iPhone) or 30 (Android) over the first 60% of the way. A 1 px line and a soft shadow on its left edge. A 7% veil.
- The menu lies under it: starts 44 to the left at 25% opacity, arrives with the finger.
- Let go: past half way, or faster than 350 pt a second, it goes on; otherwise back. The spring takes the finger's speed and can be caught again at any moment.
- Close: pull left, tap the page's edge, Android back.
- Choosing a place changes the page while the menu is open, then the page comes back over it. No second transition.
- iPhone: a page opened from inside another page goes back with the same pull; the menu is one tap on Back away. Android: leave the system's back edge alone (don't exclude gestures), and use predictive back for opened pages.
- SwiftUI: one ZStack, `.offset` from a `DragGesture` or, to share with scroll views, a `UIPanGestureRecognizer` through `UIGestureRecognizerRepresentable`. Compose: `AnchoredDraggableState` with two anchors; not `ModalNavigationDrawer`, which slides over the page.
- Tablets and folded-open phones: the menu stays beside the page (proposed; not drawn).

### Movements and haptics
Springs as SwiftUI means them: response in seconds, damping fraction. For Compose, stiffness = (2π / response)².

| When | Movement | iPhone | Android |
|---|---|---|---|
| Side menu | follows the finger, spring 0.42 / 0.88 | .impact(.soft) as it passes half way | GestureThresholdActivate |
| Open a row | the row grows into the page: `.navigationTransition(.zoom)`; Android container transform, 0.40 / 0.92 | none | none |
| Back | the reverse; interactive | .soft when it lets go past the point | the system's own |
| The box opens | grows from its own place as the keyboard rises, 0.36 / 0.84 | .light | ContextClick |
| Save a note | the box folds upward and fades; the message slides in | .success | Confirm |
| Sheet | 0.38 / 0.86, dragged down to close | none | none |
| Menu | from the button's corner, 0.28 / 0.72 | .medium on hold | LongPress |
| Tick a to-do | the tick springs from 20% size, 0.28 / 0.72 | .success | Confirm |
| Heading rail | list slides in 30 from the right; the page scrolls with 0.40 / 0.92 | .selection at each heading | SegmentFrequentTick |
| Arrive at a line | highlighter sweeps left to right in 0.6 s, stays 1.4 s, leaves in 0.8 s | .soft | GestureThresholdActivate |
| Notes arrive | each block rises 14 and fades in, 70 ms apart | .success once | Confirm |
| Move a card | from its old column to the new one, 0.40 / 0.92 | .success | Confirm |

- Reduce Motion: cross-fades of 170 ms, no sweep (the line is simply yellow for 2 seconds).
- 120 frames a second where the phone has it. Nothing on the main thread while a finger is down.

### Reading long pages
- Lazy blocks: one row per block. SwiftUI's `LazyVStack` is not enough for thousands of rows with editing; use a `UICollectionView` or a TextKit 2 view. Compose: `LazyColumn` with stable keys (the block ids).
- Target: a page of 2,000 blocks opens from the phone's copy in under 200 ms and scrolls without a dropped frame on a three-year-old phone. Measure before adding features.
- Rail: at least 20 pt per heading, at most the middle 60% of the screen; with more headings than fit, show levels 1 and 2 only. VoiceOver and TalkBack: an adjustable control named "Headings on this page".
- Keep the place. Reopening a page lands where you left it (proposed).
- Tables scroll sideways inside the page. Columns stack, first column first.

### The editor: the largest piece
Keeper's documents are Yjs, written by BlockNote. The blocks are declared in packages/blocks/src/schema.ts, version 9.

**A conflict to settle first.** specs/epics/keeper-meetings/design.md section 8 chose Tauri around the web app for phones and rejected a native rebuild, because it means a second editor. This design does what the owner asked for on 31 December 2026: native. Record that as a new decision before starting.

- Read and write the same Yjs document with Yrs (the Rust port of Yjs) through its Swift and Kotlin bindings, or a small Rust crate of our own behind UniFFI. Check their upkeep and licence first.
- The danger: an editor that does not know a block can delete it. Never rebuild the document from what is on screen. Change only the text or attribute that was edited. Draw an unknown block as a gray tile with its name, keep it untouched.
- Send the schema version with each save and honour 409 `schema_too_new`: reading goes on, writing waits for an update.
- A parity test: the fixtures in tests/pages-worker, opened and saved by both apps, must come back byte for byte equal in content.
- Order of blocks. First: text, headings 1 to 3, lists, to-do, toggle, quote, callout, divider, code, image, page link, mention, date. Then: table, file, bookmark, inline database, comments on a block. Later, shown but edited on the web: columns, synced blocks, embeds, equations, diagrams, buttons.
- Fallback if this takes too long: the native app with the web editor in a web view for the page body only. Everything else stays native. Decide after a two week trial, on a real phone, with typing in Malayalam, Hindi and Japanese keyboards, autocorrect, dictation and selection across blocks.

### Data
- API: the edge at `/v1`, as packages/sdk uses it. Contracts: packages/contracts. Generate Swift and Kotlin types from them; don't write them by hand.
- Used by these screens: auth/login start and complete, auth/oauth, auth/sso; organizations/{org}/pages, …/versions, …/comments, …/grants, …/public-link, …/room-ticket and the room socket; …/search; …/chats and its socket; …/meetings, …/audio/{seq}, …/stop, …/enhance, the live socket; …/databases/{id}/query and /rows; …/teamspaces; …/inbox.
- On the phone (built as files instead, see KZ-18 in IMPLEMENTATION-STATUS.md): SQLite (GRDB, Room). Tables for pages, documents as Yjs updates, values, comments, inbox, chats, and an outbox. The rules of keeper-offline apply as they are: client-made ids, an `Idempotency-Key` on each change, the server alone decides access, everything wiped on sign-out.
- Session token in Keychain or Keystore. Offline shows a small cloud and nothing else.
- The note's suggested page: same rule as lib/capture.ts (a title that shares a word with the note), on the phone.

### Recording
- Reuse apps/desktop/src-tauri/keeper-mobile-audio: it already holds Swift and Kotlin recorders for the microphone with the screen locked. Its code has not been tried on a real phone yet, by the repository's own notes.
- 30 second pieces, 16 kHz mono, each safe on the phone before it is sent.
- iPhone: `audio` background mode, a Live Activity with time and Stop. Android: foreground service with a notification, and the red time in the app's own status bar area.
- Ask before recording when the workspace's setting says so (keeper-consent). The phone records the room through its microphone, never another app's sound.

### Server work this design needs
1. Push notifications for mentions, replies, shares and notes ready. keeper-collab leaves push out today.
2. Sign in with Apple, if Google sign-in is offered on iPhone (App Store rule; check the current text).
3. Account deletion from the app, which both stores ask for. Not found in the code; check.
4. Nothing else: the screens above read what the API already gives.

### Order of work
1. The trial of the editor and the document on both phones. It decides everything after it.
2. Sign-in, side menu, All pages, reading a page, search, offline copy. A useful app for reading.
3. Writing, the box, New page, comments, share.
4. Meetings and recording. Ask.
5. Databases, inbox with push, settings.
6. Home Screen widget for the box, share into Keeper from other apps, Siri and Gemini "add a note" (proposed; not drawn).

### Open for the owner
- Name and icon: the code says Memorize on every screen; the owner says Keeper.
- (proposed) Ask inside the same box as Write; the heading rail; swipe on rows.

### Checked and not checked
- The design's scripts ran for both phones in a simulated page: every listed feature, touch pulls, typing, recording, search, offline and first open, with no error. Still pictures of the main screens were looked at in light and dark.
- Not seen running in a real browser or on a phone, so smoothness, blur and feel are unproven. No screen reader was tried.

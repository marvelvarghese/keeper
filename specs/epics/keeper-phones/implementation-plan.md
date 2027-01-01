# keeper-phones — implementation plan

Each task is one pull request, as `docs/keeper/STATE.md` §5 describes, with its
contract in `tasks/`.

## KZ1 — the phone's frame on the web

**Done when**
- under 768px a pull to the right moves the page aside with the finger and
  shows the side menu; a pull to the left, a tap on the page or Escape closes it
- Home, Meetings and Ask are reached from one button at the bottom, and there
  is no tab bar
- from 768px up nothing changed

**Tasks**
- KZ-1: This spec, and the decision to go native.
- KZ-2: The side menu, the one button and the box, under 768px.

## KZ2 — reading and lists on the web

**Done when**
- a page with three headings or more shows them at its right edge; sliding a
  thumb along them (or pointing at them with a mouse) moves the page
- in All pages on a phone a row is swiped to add it to favorites or move it to
  the trash, with Undo

**Tasks**
- KZ-3: Headings at the edge of a long page.
- KZ-4: All pages as a phone's list, with swipes.

## KZ3 — the editor trial

One screen in each app: sign in to stage, open a page by its address, edit its
text, save. It decides everything after it.

**Done when**
- every fixture in `tests/pages-worker` opened and saved by both apps has the
  same content
- a block the app does not know is shown and kept
- typing with autocorrect, dictation, and a Malayalam and a Hindi keyboard was
  tried on a real phone

**Tasks**
- KZ-5: The document on the iPhone and Android: read, change one block's text,
  save, with the parity test.
- KZ-6: Return, Backspace, kinds of block, styles and undo in the document.
- KZ-7: The trial app for Android: the screen to write on, with the first blocks.
- KZ-8: The trial app for the iPhone, the same.

## KZ4 — the native apps

The order in `design.md` part 2, a task per screen group. The frame does not
wait for KZ3's answer: if the editor has to be the website's in a web view, that
is the page's body only.

**Tasks**
- KZ-9: Android: the side menu, the one button, Home, All pages, Meetings,
  Inbox, search and a new note, around KZ-7's editor.
- KZ-10: The iPhone: the same.
- KZ-11: Ask, on both.
- KZ-12: The microphone's sound as the chunks the server takes, in the crate
  both apps share.
- KZ-13: Recording a meeting on both: the notice, the workspace's rules, the
  chunks kept until they are sent, Stop and the notes.
- KZ-14: Comments on both: read, answered, resolved, and opened from the inbox.
- KZ-15: Share on both: who can open a page, inviting, and publishing.
- KZ-16: Databases on both: table, board, list and calendar, and a row.
- KZ-17: Settings on both: you, your meetings, the workspace, the trash, sign out.
- KZ-18: Notes without a connection, and staying signed in, on both.
- KZ-19: A recording's sound is on the phone until the server has it, on both.

## KZ5 — the website as the apps look

The owner, January 1: the website in a phone's browser should be exactly like
the iPhone and Android design, letters and colours included. The design is the
page both apps were built to. Where a browser cannot do what an app does, it
comes as near as it can and `IMPLEMENTATION-STATUS.md` says so.

**Tasks**
- KZ-20: The letters and colours, the header, the side menu, the foot, Home,
  All pages and a page.
- KZ-21: Meetings and a meeting's page, Ask, search, a new note, the inbox,
  Settings, databases, sheets, menus and messages, signing in.

## Sequencing note

KZ-1, KZ-2, then KZ-3 and KZ-4 in either order. KZ-5 can start beside them: it
touches no file of the website.

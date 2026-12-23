# keeper-capture (KY) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KY1 — what was on screen | KY-1 merged; KY-3 built, off and not merged until it was tried in real calls | #254 |
| KY2 — speak instead of type | KY-4 in review | #257 |

## What was measured

- **KY-1, in a container's Chromium, not on stage:** a made-up deck in a shared
  tab, a new slide every 11 seconds, through the app's own capture code:
  20 slides
  gave 20 pictures of 20 to 40 KB, the first a second after it was shown and
  the others within 30 ms. A real talk, and one inside a call, were not tried.

## Departures from the design

- **KY-1: a part of the picture that never keeps still is left out of the
  comparison** (a face beside the slides, a film in one). By the design's rule
  alone a talk in a call's own tab would give no slide at all, as its faces
  move. With more than half of the picture moving nothing is kept.
- **KY-1: the moment is when the last frame came**, not when the 5-second look
  found it, so it is nearer when nothing else on the slide moves.
- **KY-1: slides are not kept for later without a network.** They wait in memory
  and go when it is back; what has not gone up when the recording stops, after
  5 seconds more, is lost, and the app says how many. Sound is kept on the
  device (KG-10); pictures of a screen are not left there.
- **KY-1: "off until the member turns them on" is remembered in this browser**,
  and so is having turned them off in a meeting. A recording whose slides were
  turned off cannot turn them on again without sharing again.
- **KY-1: the server takes one until the recording is stopped, also before its
  first audio has arrived**, as audio is.
- **KY-1: where a workspace keeps transcripts to who recorded (KW-4), its slides
  are kept to them too**, though the design gives them the page's access: they
  are of the same meeting. One that is on the page is the page's.
- **KY-1: deleting the transcript deletes the slides**, by hand or by retention.
- **KY-1: the notice for the others and their link's page say that slides are
  kept** (KW-1, KW-2), also after a member's or a workspace's own text. The page
  says it from the first one on.
- **KY-1: slides of a meeting nobody stopped expire by their own age**, where
  transcripts have one: such a meeting never gets a finished transcript.
- **KY-1: a copy is a copy.** A page someone who may see the slides copies takes
  its own copy of those shown on it, which stays when the transcript is deleted.
- **KY-1: numbers are not hidden in pictures** (KW-5 is about transcripts).
- **KY-1: "deleting one that a block shows asks first" comes with KY-2**, which
  is what puts them in blocks.

## KY-4

What was measured, in a container, on no person's voice and no Mac or Windows
machine: made-up speech of 3.5 and 8.8 seconds became text in 0.8 and 1.0
seconds on 4 cores with the language set, 1.4 and 1.7 with it detected. In
Chromium, with the real editor and a stand-in for the shell, the text landed at
the cursor, over a selection, in a table cell and after a picture, each time as
one undo step.

- **The shortcut works in a page's text**, not everywhere in Keeper: that is
  where there is a cursor to write at. Titles, comments, a synced block's text
  and the chat do not take it.
- **It is Ctrl+Shift+Space on a Mac too**: a page is not told when a key held
  with ⌘ is let go.
- **Two minutes at most**, then what was said is written. The plan's "within two
  seconds" holds for a sentence or two: 38 seconds of speech took 5.3 in the
  container.
- **Closing the window ends a dictation**, and nothing is written.
- **Selected table cells are not replaced**: the words go in a line after the table.
- **The model is asked for, not fetched**: without it the page points to Settings.

A person must still check on a Mac and on a Windows machine: the system asks for
the microphone the first time; hold, speak, let go writes the words; a second
language; Bluetooth headphones; that a meeting being recorded refuses it; and
that Keeper does not take it for a call. On the Mac also: refuse the microphone,
and see that Keeper says so and not "Nothing heard"; and press Record while
holding the shortcut, and see that only the recording has the microphone.

## KY-3

Built and off (`KEEPER_SLIDES=1` turns it on for one start of the app). Tested in
a container: the rules against the browser's on one table, choosing the window,
the pictures, the page's side. **No window was ever captured**: the Mac and
Windows code is compiled, and never ran.

- **Only a window whose title says it is the meeting**, and only Zoom's, Teams'
  or a browser's: the design says "the largest on-screen window" of the app. But
  that may be a chat, a calendar or, in a browser, any tab. A title in another
  language may not be known, and then no slide is kept.
- **macOS 14 at least**, where one window's picture can be asked for. Sound needs
  only 13.
- **On a Mac the call must have been noticed before the recording began**, with
  "Watch for calls" on: once Keeper uses the microphone, macOS does not say who
  else does.
- **The moment is when a look found it**, up to 5 seconds late.

A person must do this on a Mac (14 or later) **and** on Windows, with made-up
slides, in **Zoom, Teams and Meet**, and write down what came of it:

1. Start the app with `KEEPER_SLIDES=1`. In a call where someone else shares a
   deck of 10 slides or more, press Record with "Keep its slides" on.
2. The panel says "Keeping slides", the indicator too. Each slide is there once,
   within 5 seconds of when it was shown.
3. With only faces in the window for five minutes, nothing is kept. If faces are
   kept, write down how many: that decides whether it ships.
4. Put another window over the call, then minimise it: no picture of the other
   window is ever kept, and the panel says it is looking for the call's window.
5. In Zoom and Teams, open the chat, the calendar and the home window; in the
   browser, go to another tab. None of them is ever kept.
6. After the call is over and while still recording, nothing more is kept.
7. The app in another language than English, if someone uses one.
8. On Windows, whether the border around the window is acceptable.
9. "Turn slides off", and the workspace's switch, stop it at once.

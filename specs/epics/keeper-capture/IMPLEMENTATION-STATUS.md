# keeper-capture (KY) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KY1 — what was on screen | KY-1 and KY-2 merged and on stage; KY-3 is a draft, off until it was tried in real calls (#258) | #254, #260 |
| KY2 — speak instead of type | KY-4 merged, and not yet tried with a microphone; KY-5 is a draft that waits for KN-7 (#259) | #257 |

## What was measured

- **KY-1, in a container's Chromium, not on stage:** a made-up deck in a shared
  tab, a new slide every 11 seconds, through the app's own capture code:
  20 slides
  gave 20 pictures of 20 to 40 KB, the first a second after it was shown and
  the others within 30 ms. A real talk, and one inside a call, were not tried.

## Seen on stage (2026-12-23)

With throwaway accounts and made-up pictures; the app in a container's Chromium.

- **KY-1.** Recording with a made-up deck in a shared tab: "Keep its slides" is
  off until asked; the indicator and the notice for the others say that slides
  are kept; 4 slides of 11 seconds each gave 4 pictures, twice, the later ones 11
  seconds apart as they were shown; they stand in the transcript panel by their moments, and
  one was deleted there. **With 9 seconds a slide, 1 of 4 was missed**: by the
  design's rule one may need 10 seconds on screen. Over the API: a deleted one is
  gone with its file and an address signed before; a stranger gets nothing; the
  workspace's switch stops new ones; none after Stop; all go with the transcript.
- **KY-2, without a model** (`MEETINGS_LLM_API_KEY` is not set: Enhance answers
  503). Slides put in the page as the editor would: each says it is in the notes;
  deleting one answers 409 first, then takes it out of both, and what was nested
  under it stays; deleting the transcript takes the rest out and leaves the words.
  In a workspace that keeps transcripts to who recorded, a second member sees the
  page and no slide, until it is on the page.
- **KY-4, with a stand-in for the desktop app:** a browser shows nothing of it;
  with the stand-in the words land at the cursor, one undo takes them and only
  them, the member's language and vocabulary go with them, and it says why it does
  not start during a recording or without the model.

**Not seen anywhere:** a real talk or a slide show in a real call; a model that
was given a slide; any browser but Chromium; dictation with a microphone, on a
Mac or on Windows; anything signed in on prod.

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
- **KY-2: slides leave the notes with the transcript**, by hand and by retention:
  what was recorded is not kept in the notes past the time chosen for it. The
  words stay. The dialogs and settings say so.
- **KY-2: only the meeting's own page is asked** whether it shows a slide. One a
  member moved to another page shows there that it is gone.
- **KY-2: a slide the member put in their own notes is sent as their image**, not
  as a slide too.
- **KY-2: notes load nothing from an address the model wrote**, and link to none
  that is not in the member's notes or the transcript, whatever a slide told it.
  The words stay.
- **KY-2: 20 pictures in all**, the member's own images first: past that the
  provider refuses larger ones.
- **KY-2: a slide the AI placed is for everyone who can open the page**, also
  where transcripts are kept to who recorded. The setting says so.
- **KY-2: where a workspace turned slides off, those it has are given to no
  model** either.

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

## KY-5

Built, and **not to be merged before signed builds (KN-7)**. What is missing is
the owner's: an Apple Developer certificate with notarisation, and a Windows code
signing certificate. Tested in a container: one hold at a time, the order of a paste
and every reason not to paste, with a stand-in for the system. The Mac and Windows code is
compiled, and never ran.

- **The shortcut is the page's one**, taken from the system only while Keeper's
  main window is not in front.
- **A password field is one the system tells of.** On a Mac any app's secure
  input stops it, as the design says. On Windows a text field that does not say
  is taken for a plain one, and anything else that does not say is not pasted
  into. A password asked for in a terminal is not noticed on either.
- **While one is being written another cannot begin**: the small window says so.
- **Signing out turns it off** on that computer.
- **If another app came to the front meanwhile nothing is pasted.** The words are
  lost then, unless the member keeps them in a page.
- **Keeping them in a page needs the network**, and is chosen on each computer.
- **Linux is not offered it.**

A person must check on a Mac and on Windows, with signed builds:

1. Turned on, a Mac shows the reason, then macOS's question; refused, nothing is
   ever pasted and Settings says what to do; taken back later, the same.
2. In a mail, a document in a browser, a chat, a terminal and a code editor: the
   words land at the cursor, once.
3. A picture, formatted text and files on the clipboard are there again after.
   The words are not in Windows' clipboard history (Win+V) or a clipboard manager.
4. A password field of the system, of each browser and of a password manager:
   nothing is pasted. On Windows also which apps are refused though they have a
   plain field.
5. Going to another app while it writes: nothing is pasted in either.
6. The small window takes no focus, also over a full-screen app.
7. A keyboard layout on which V is elsewhere (Dvorak), on the Mac.
8. An app that runs as administrator, on Windows: nothing breaks.
9. After an update of the app, the permission is still there.
10. Hold it, and while holding click Keeper's window: the microphone is let go of
    (the system's sign for it goes off). Two short sentences one after the other.
11. On a Mac that asks before an app reads the clipboard: what is asked, and that
    refusing it pastes nothing and loses nothing.
12. On Windows first of all that the small window opens and nothing hangs.

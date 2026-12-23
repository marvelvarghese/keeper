# keeper-capture (KY) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KY1 — what was on screen | | |
| KY2 — speak instead of type | KY-4 in review; KY-5 built, not merged: it waits for KN-7 | |

## Departures from the design

None yet.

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
- **Two minutes at most**, then what was said is written.
- **The model is asked for, not fetched**: without it the page points to Settings.

A person must still check on a Mac and on a Windows machine: the system asks for
the microphone the first time; hold, speak, let go writes the words; a second
language; Bluetooth headphones; that a meeting being recorded refuses it; and
that Keeper does not take it for a call.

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

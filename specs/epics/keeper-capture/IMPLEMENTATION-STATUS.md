# keeper-capture (KY) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KY1 — what was on screen | KY-1 merged; KY-2 in review | #254 |
| KY2 — speak instead of type | | |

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

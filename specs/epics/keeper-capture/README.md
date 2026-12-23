# Epic: keeper-capture (KY)

**Slides shown in a call land beside the transcript and in the notes, and you
can speak instead of type.**

Half of many meetings is on the screen, and Keeper hears only the other half.
The browser already gives Keeper the shared tab's video and Keeper throws it
away. The desktop app already has the screen permission, a global shortcut and
Whisper on the device.

For people in slide-heavy calls, and people who think faster than they type.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KY** (KY1–KY2) |
| Builds on | keeper-meetings (KG): capture, `keeper-audio`, `keeper-whisper` · keeper-files (KF) · keeper-offline KN-6, KN-7: the desktop app and its signing · KV-5: images in Enhance |
| Changes | Capture keeps frames; one table; the desktop app may ask for the accessibility permission |
| Decisions locked | (1) Snapshots are off until the member turns them on, show while on, and can be turned off in a meeting. (2) Only the shared tab or the meeting's window is captured; when Keeper cannot tell which it is, it captures nothing. (3) Still pictures only; no video is recorded or stored. (4) A snapshot has its page's access, trash and purge. (5) Voice typing runs on the device; no audio leaves it. (6) Not planned: Apple Watch, phone calls, phone keyboards. |
| Gate | KY-1 can land early. KY-3 on Windows and KY-6 need new native code; KY-6 needs signed builds (KN-7). |
| Shipped as | |

## Rules shared by KV, KH, KE, KX, KW and KY

1. Keeper is for notes and data; it works in full with no recording and no AI.
2. AI never changes a member's own words unless asked, and it can be undone.
3. Nothing a member cannot open is read, shown or sent for them.
4. What Keeper makes from a meeting is an ordinary page, block or row:
   editable, shareable, exportable. Transcripts, drafts and chat history are
   the exceptions, and each spec says why.

## Read order

1. `design.md` — the model, the routes, what is out
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KY1 — what was on screen | Snapshots from the browser, macOS and Windows, in the notes | the notes show the slide being talked about |
| KY2 — speak instead of type | Voice typing in Keeper, then anywhere | a member dictates a paragraph into a page, and into another app |

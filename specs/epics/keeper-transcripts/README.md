# Epic: keeper-transcripts (KV)

**A transcript says who spoke, in the right language and spelling, can be
searched, copied and deleted, and turns into notes on the page without a
button.**

Keeper records a meeting onto a page (keeper-meetings), but its transcript is
one voice: the microphone and the call are mixed before anything is
transcribed, so `kg_transcript_segments.speaker` is always null. The member
cannot set a language, teach Keeper a name, search the transcript or delete it,
and notes wait for a click. Everything later (action items with owners, people,
chat answers) is only as good as this text.

For anyone who takes notes in meetings. When it ships, notes say "Priya will
send pricing" because Keeper knows Priya said it.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KV** (KV1–KV3) |
| Builds on | keeper-meetings (KG) as built: `Transcriber`, `ChunkRecorder`, `mix.rs`, Enhance, the 2-minute sweeper · keeper-files (KF) for images |
| Changes | A second speech provider beside Whisper; two tables; audio may be kept until the recording is finished (KG §2 deleted each chunk once transcribed); Enhance can run on its own |
| Decisions locked | (1) Me and Them come from which source was loud, measured on the device before the mix, not from a model. (2) A name comes from the meeting app, the calendar or the member. Never from recognising a voice. (3) The transcript stays beside the page, not in it; it is searchable and chat can read it. (4) Notes are appended below the member's own (KG-F stands). (5) Audio is deleted when the final pass ends, and at most 24 hours after Stop. |
| Gate | KV1 is user-visible from KV-2. KV-9 needs the KU-8 extension; KV-10 needs signed builds (KN-7). |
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
| KV1 — who spoke, in which language | Me/Them, the speech provider, language, vocabulary | a call's transcript says Me and Them, in the member's language, with their product names spelled right |
| KV2 — a transcript you can use | Search, copy, delete, rename, automatic notes, images, retention | Stop is the last click: the notes are on the page a minute later |
| KV3 — speakers by name, and transcripts from elsewhere | Speaker separation in a room, import, names from Meet, Zoom and Teams | a call's transcript names the people on it |

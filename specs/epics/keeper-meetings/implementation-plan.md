# keeper-meetings — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KG-n-<slug>` branch with the `Orun-Task: KG-n` trailer, created in
Orunbase with its contract first (`docs/keeper/STATE.md` §5). A milestone is
✅ when its "done when" list is true on stage, recorded in
`IMPLEMENTATION-STATUS.md`. Recording is verified in a real browser (or the
native app) with a real meeting of at least five minutes, and the steps and
timings are written in the PR.

## KG0 — the spec

**Done when**
- this directory, `epic.yaml` and `tasks/KG-1.TaskContract.yaml` through `KG-17` are on main
- `specs/epics/README.md` lists the epic and the parity ledger carries rows 44–46 as §14 of the design says

**Tasks**
- KG-1: the keeper-meetings doc set and task contracts

## KG1 — record, transcribe, enhance on the web

Vocabulary first (contracts, the table, the Worker answering create and
read), then the mutators (audio and transcription, then Enhance), then the
screen. Every server step is testable on stage through the SDK before the
screen exists.

**Done when**
- `POST …/meetings` makes a page and a meeting; a member who cannot open the page gets 404 for the meeting
- recorded chunks reach R2, the queue transcribes them in order, and each chunk is deleted from R2 when its segments are stored
- Enhance appends *Enhanced notes* after the member's notes as a version the page history can restore
- on stage, a five-minute recording of the mic and a shared tab gives a transcript within two minutes of Stop
- `meeting.audio_seconds` and `meeting.llm_tokens` are recorded for the workspace
- a first recording shows the consent notice; recording shows an indicator throughout

**Tasks**
- KG-2: contracts, migration, meetings-worker, policy actions, the edge facade and SDK (create, read, list)
- KG-3: audio upload, the transcription queue, Workers AI Whisper, transient audio, metering
- KG-4: Enhance: the LLM provider, the prompt, writes through pages-worker, re-runs, metering
- KG-5: the meeting screen: Record (mic + tab), the transcript panel, Enhance, consent

## KG2 — the live transcript

**Done when**
- the `MeetingSession` Durable Object holds a WebSocket through the edge, authenticated, and streams to the chosen vendor
- interim words show within about two seconds of speech; final segments are stored and survive a reload
- a dropped stream is filled by the batch path on Stop, with no duplicated or missing minutes

**Tasks**
- KG-6: the live session: Durable Object, the WebSocket route at the edge, the streaming provider
- KG-7: the live panel in the app, reconnect, and the batch gap-fill

## KG3 — templates and agents

**Done when**
- built-in templates and workspace templates are chosen on the meeting screen, and Enhance's output follows their sections
- an admin adds a template in Settings; a member cannot
- `list_meetings`, `get_transcript` and `enhance_meeting` work from Claude Code on stage with the member's access, and a read-only connection cannot enhance

**Tasks**
- KG-8: meeting templates (built-in and per workspace)
- KG-9: MCP meeting tools

## KG4 — record offline

**Done when**
- on stage, offline, a member creates a meeting, records five minutes and types notes; on reconnect the chunks upload in order, the transcript appears, and a queued Enhance runs
- signing out removes the local audio store; a chunk the server refuses is dropped with one toast

**Tasks**
- KG-10: the audio outbox and offline meetings

## KG5 — the desktop app records calls

**Done when**
- inside the Tauri app, Record captures system audio and the mic on macOS 13+ and Windows 11 during a native Zoom or Teams call, with no bot in the call
- the chunks have the browser's format, and the server path is unchanged
- with on-device transcription on and the network off, a meeting gets a transcript; it syncs as `source = device` on reconnect

**Tasks**
- KG-11: the `keeper-audio` crate: system audio capture, chunking, the disk outbox
- KG-12: on-device transcription with whisper-rs

## KG6 — the phone app

**Done when**
- the static export of the app runs inside Tauri on iOS and Android and opens offline
- an in-person meeting is recorded for ten minutes with the screen locked on both, and uploads on reconnect
- once the owner has the accounts, builds are in TestFlight and Play internal testing

**Tasks**
- KG-13: Tauri mobile builds, the bundled app, the background recording plugin
- KG-14: signed store builds and release (owner-gated)

## KG7 — the calendar

**Done when**
- a member connects Google Calendar with read-only scope; Home lists today's meetings; *Take notes* makes a titled meeting page with attendees
- disconnecting removes the stored token
- the same works with Microsoft 365

**Tasks**
- KG-15: Google Calendar
- KG-16: Microsoft 365 calendar

## KG8 — ask your meetings

**Done when**
- a question across meetings answers with links to the meeting pages it used
- a test with two members and a restricted meeting page proves the restricted page is never retrieved or cited for the member who cannot open it

**Tasks**
- KG-17: retrieval and answers across meetings
- KG-31: the list of meetings says nothing of those the caller cannot open

## KG11 — your day, the meetings calendar and the library

**Done when**
- Home opens with a brief of the member's day, today's to-dos with a suggested time for each, and the next meeting; the brief changes as soon as a to-do is done or an event moves
- the Meetings page shows the week from the connected calendar beside the workspace's meetings, and the meetings waiting for notes
- All pages lists, filters, sorts, favourites and trashes pages; Enhance's lines are grey with timestamps that open the transcript

**Tasks**, landed in this order (design.md §16)
- KG-22: the spec
- KG-23: All pages
- KG-24: the meetings calendar
- KG-25: meeting settings and recording automatically
- KG-26: provenance in enhanced notes
- KG-27: to-dos
- KG-28: your day
- KG-29: the day strip
- KG-30: trash retention, search filters, the calendar in setup

## Sequencing note

KG1 needs only what is built (pages, R2, the edge, MCP's attribution), so it
can start as soon as this spec is adopted, ahead of the epics after it in
the roadmap. KG2 follows KG1. KG3 needs KG1; KG-8's picker can share
keeper-release's template picker if that has landed, but does not wait for
it. KG4 waits on keeper-offline KN-2 and KN-3. KG5 waits on KN-6 (the Tauri
shell); KG-12 needs KG-11. KG6 needs KG-11 (the shared crate) and KG4 (the
outbox); KG-14 waits on the owner's Apple and Google accounts (KG-E). KG7
needs KG1 only, but its OAuth clients need the owner (KG-G). KG8 waits on
keeper-sharing (KS) for effective access. KG10 needs KG7 (the calendar) and KG1 (Enhance); its brief uses the same LLM key as Enhance and falls back to a template without it.

## KG12 — a place for meetings

**Done when**
- a member's meetings are listed under Meetings in the sidebar and on the Meetings screen, however old, and an unfiled meeting is not among their pages
- a meeting moved under a page shows there and under Meetings as the same page, and can be taken out again, with a mouse, a keyboard and on a phone
- nobody can open or see the name of a meeting they could not before

**Tasks**, landed in this order (design.md §17)
- KG-32: every meeting on the Meetings screen
- KG-33: meetings in the sidebar, out of the page list, and movable
- KG-34: record in one press, and word when the notes are ready

KG-32 is first, so that no meeting leaves the page list before there is a
place that lists it. Both change files that keeper-consent KW-4 and
keeper-chat KH-3 change (the Meetings screen, the sidebar, the page screen),
so they start once those two are on main. No migration.

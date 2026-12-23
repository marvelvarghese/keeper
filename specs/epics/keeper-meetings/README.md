# Epic: keeper-meetings (KG)

**People take meeting notes in Keeper today, but Keeper hears nothing: the
notes are whatever someone typed while also trying to talk. Granola showed
the better shape: no bot joins the call, the app records and transcribes on
its own, and afterwards your rough notes and the transcript become
structured notes. Keeper already has the hard half of that: every page is a
Yjs document with one merge function, agent writes are restorable
versions, and the MCP door lets an agent read the result with the member's
own access. This epic adds the meeting: a page with a recording attached,
a transcript, and Enhance, which writes notes into the page through the same
merge as everything else. It ships on the web first, then offline, then in
the Tauri desktop app (system audio, which only native code can capture) and
on phones (in-person meetings with the screen locked), then reads the
calendar and answers questions across meetings.**

This is for the member who lives in calls: they open a meeting page, press
Record, type three lines, and get notes that are better than the ones they
would have written, in the workspace their team already reads, with no audio
kept unless they ask.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KG** (KG0–KG8) |
| Owner(s) | `apps/meetings-worker` (new: meetings, transcripts, the live session, speech-to-text, Enhance) · `apps/pages-worker` (writes Enhance's blocks; still the only writer of page content) · `apps/api-edge` (the meetings facade, the WebSocket route) · `apps/mcp-worker` (meeting tools) · `apps/web-console-next` (the meeting screen) · `apps/desktop` (Rust: audio capture, local Whisper, mobile builds) · `packages/contracts`, `packages/policy-engine`, `packages/db`, `packages/sdk` |
| Builds on | keeper-core KP1 as built · keeper-files (R2, the upload path) · keeper-mcp (agent-attributed writes, the tool envelope) · keeper-offline KN-2 (local documents) for KG4, KN-6 (the Tauri shell) for KG5 and KG6 · keeper-release (templates) for KG3 · keeper-sharing (search, effective access) for KG8 |
| Changes | A new Worker and its migration, a Durable Object, two new runtime secrets (speech-to-text, LLM), a Rust crate in `apps/desktop`, mobile targets for that crate. Reverses the ledger's "not planned" on row 44 for meetings and on row 45 for the calendar; adds row 46. |
| Decisions locked | (1) A meeting is a page plus a `kg_meetings` row; access to the meeting is access to its page, decided by pages-worker. (2) pages-worker stays the only writer of page content: Enhance writes through it as an agent-attributed, restorable version, never into D1 directly. (3) Audio is transient by default: deleted from R2 as soon as its transcript is stored; keeping it is a per-workspace setting, off. (4) Speech-to-text and the LLM sit behind provider interfaces in meetings-worker, chosen by config, so a vendor can change without a contract change. (5) Rust only in the native apps (`apps/desktop`); every Worker and the app stay TypeScript. (6) Native apps are Tauri 2 on desktop and mobile from one crate; mobile bundles the static app instead of loading the hosted site. |
| Gate | KG1 is the first visible change (the meeting screen on stage). |
| Shipped as | |

## Read order

1. `design.md` — the model, the pipeline, the native apps, and the decisions with their reasons
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong, and what the owner decides
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KG0 — the spec | this doc set and the task contracts | it is on main |
| KG1 — record, transcribe, enhance on the web | meetings-worker, migration, edge facade, SDK, batch transcription, Enhance, the meeting screen | a member records, gets a transcript and enhanced notes on stage, and no audio is left behind |
| KG2 — the live transcript | a Durable Object per session, a WebSocket through the edge, streaming speech-to-text, the live panel | the transcript follows speech while the meeting runs |
| KG3 — templates and agents | meeting templates, MCP meeting tools | Enhance follows a template; an agent reads and enhances meetings |
| KG4 — record offline | an audio outbox on top of KN-2's local documents | a meeting recorded offline is transcribed and enhanced on reconnect |
| KG5 — the desktop app records calls | Rust system-audio capture, optional on-device Whisper | a native call is recorded with no bot; transcription can run with the network off |
| KG6 — the phone app | Tauri mobile builds, background recording, store release | an in-person meeting is recorded on a phone with the screen locked |
| KG7 — the calendar | Google and Microsoft calendar connections | today's meetings appear on Home and become pages in one click |
| KG8 — ask your meetings | retrieval across the meetings a member can open | answers cite only meetings the member can open |
| KG12 — a place for meetings | every meeting on the Meetings screen; the latest in the sidebar; meetings leave the page list unless filed under a page | meetings no longer bury the notes, and one can still sit under its project |

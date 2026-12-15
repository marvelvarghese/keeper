# keeper-meetings (KG) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KG0 — the spec | ✅ 2026-12-15 | #37 |
| KG1 — record, transcribe, enhance on the web | in progress: KG-2, KG-3 on stage; KG-4 needs the LLM key; KG-5 (the meeting screen) in review | #38, #39, #40 |
| KG2 — the live transcript | | |
| KG3 — templates and agents | in progress: KG-9 (MCP tools) merged; KG-8 (templates) in review | #42 |
| KG4 — record offline | | |
| KG5 — the desktop app records calls | | |
| KG6 — the phone app | | |
| KG7 — the calendar | | |
| KG8 — ask your meetings | | |

## Verified on stage

- **KG-2 (2026-12-15).** A throwaway account created a meeting (201, a page
  titled as asked), read it and listed it; an unknown meeting id answered
  404 and a request without a token 401.
- **KG-3 (2026-12-15).** Two spoken WebM/Opus chunks (13.4 s and 9.5 s, made
  with macOS `say` and ffmpeg at 16 kHz mono) uploaded with 201; Stop
  answered 202 with the meeting `ready`; the transcript had 5 segments in
  order, the second chunk's offsets starting at 13 403 ms. Whisper
  decodes WebM/Opus. One word was misheard ("billing" as "Bilind"). A chunk
  declaring 61 s answered 422.
- **Cross-workspace (2026-12-15).** A member of another workspace got 404 on
  get, list, transcript, audio upload and stop of someone else's meeting,
  through either workspace's path.
- **KG-5 (2026-12-15, the branch's app run locally against stage).** A
  throwaway account: New meeting in the sidebar made the page and opened it
  with the meeting bar; the consent notice showed on the first Record; with
  the microphone blocked in the automated browser, Record fell back to idle
  with a message. With `getUserMedia` replaced in the page by an oscillator
  stream, a 63-second recording uploaded chunks 0, 1, 2 (201 each), Stop
  answered 202 after 11 s, the bar said "Transcript ready" and the panel
  showed segments at [00:00], [00:30], [01:00] — each 30-second chunk was
  decoded on its own. Enhance answered 503 `llm_not_configured` and the app
  said "Enhance isn't set up for this workspace yet." In the same browser a
  rotated recorder's chunks decoded on their own and a timeslice's second
  fragment did not (`EncodingError`). Not done here: a real microphone, a
  shared tab's audio, a five-minute spoken meeting, and an Enhance that
  writes (needs `MEETINGS_LLM_API_KEY`) — these remain for stage after merge.

## Departures from the design

- **KG-3 — no Cloudflare Queue (design §2 steps 4–5).** A Queue is new
  infrastructure the brokered deploy token may not be able to create.
  Transcription runs instead in three places, all through one idempotent
  pass (`apps/meetings-worker/src/transcription.ts`): each upload transcribes
  its chunk in `ctx.waitUntil` once every chunk before it has arrived; Stop
  transcribes what is left for up to 20 seconds; a cron trigger
  (`*/2 * * * *`, stage and prod) sweeps chunks pending for over a minute,
  moves finished meetings to `ready`, and fails meetings still transcribing
  30 minutes after Stop (deleting their audio). Stop answers 202 with the
  meeting, `ready` or still `transcribing`, rather than enqueueing.
- **KG-3 — metering is written directly.** `meeting.audio_seconds` is a row
  in `metering_usage_records`, written in the same D1 batch as the chunk's
  segments (idempotent on `meeting.audio_seconds:<mtg>:<seq>`), not posted
  to metering-worker: the sweeper has no actor for metering-worker's
  `organization.metering.write` check. Same pattern as audit events.
- **KG-3 — "Keep recordings" is a constant.** `KEEP_RECORDINGS_DEFAULT =
  false`; no setting store exists. `deleted_at` doubles as the "transcribed"
  marker, so the setting will need a `transcribed_at` column.
- **KG-3 — chunk keys carry their type.** `<seq>.webm` or `<seq>.ogg`, not
  always `.webm`; `audio/ogg` is accepted beside `audio/webm`.
- **KG-3 — offsets are cumulative durations** of the chunks before, not
  seq × 30 s. Segment seq is `chunk seq × 1000 + index`.
- **KG-4 — no version restore route.** pages-worker had no route to list or
  restore page versions. Enhance's write is versioned like an agent's: the
  state before it is stored as its own version, then the write's version
  (reason `agent`, actor the member) with the new column
  `kp_page_versions.via = 'meetings-worker'` (migration
  `240_pages_version_via`; the `reason` CHECK cannot take a new value without
  a table rebuild). The repository can list versions
  (`listPageVersions`) and the append answers the `versionId`, recorded on
  the run as `page_version`; a member-facing restore is still to build.
- **KG-4 — attribution by `x-internal-caller`.** pages-worker attributes a
  write only when the header names a caller on
  `PAGE_ATTRIBUTED_INTERNAL_CALLERS` (`meetings-worker`), the request came to
  `pages.internal` (a service binding) and no agent connection is named. The
  edge forwards an allow-list of headers, so a client cannot send it (tests
  in tests/api-edge). Attribution is not authority: the member's access is
  checked as for any write.
- **KG-4 — a re-run is one write.** The append route takes
  `replaceBlockIds`: the new section goes where the last run's first block
  still is and those blocks are removed in the same merge, so a re-run makes
  one version pair rather than one per deleted block. "Edited" is a SHA-256
  of each block as pages-worker read it back right after the write
  (`kg_enhance_runs.block_hashes`, with `block_ids`, migration
  `250_meetings_enhance_blocks`); a changed block, or some but not all of
  them deleted, asks for `confirm`. All of them deleted: a fresh section at
  the end.
- **KG-4 — the heading is level 1, the outline's sections level 2.** The
  member's notes are sent to the model as Markdown (the shared converter,
  without block ids), minus the last run's section.
- **KG-4 — metering only on success, written directly** like KG-3's
  (`meeting.llm_tokens:<run id>`). A refusal or cut-off answer is billed by
  the provider but not metered to the organization; the run records its
  tokens.
- **KG-4 — no attendees yet.** The prompt has an attendees line, empty until
  KG7 brings the calendar. Templates other than the built-in General one
  arrive with KG-8; `template_id` is carried to the run.
- **KG-4 — the Markdown guard is copied** from mcp-worker
  (`src/enhance/markdown-guard.ts`): a Worker cannot import another
  Worker's source. Both should move to `@saas/blocks` together.
- **KG-9 — an agent's Enhance is the agent's.** Through MCP the page write
  carries both `x-internal-caller: meetings-worker` and the agent's
  `x-agent-connection-id`; pages-worker records the agent (actor `agc_…`,
  type `agent`, no `via`), the more specific attribution, as KG-4's rule
  already said. The run's `created_by` is the same `agc_…`.
- **KG-9 — confinement is pages-worker's.** meetings-worker checks the
  connection itself (live, same member and workspace, read-only → GET only,
  only from mcp-worker on `meetings.internal`), then forwards it on every page
  call, so a meeting whose page is outside the root tree answers 404. The
  list filters a confined connection's page of meetings with the pages
  repository's `isPageInSubtree` — at most 50 per page (an agent's list is
  capped at 50), so a page may hold fewer than `limit`; the cursor advances
  over every meeting.
- **KG-9 — agents reach five routes only.** List, get, transcript,
  enhance-runs and `POST …/enhance`; create, stop and audio answer 404 to any
  agent, whatever its access. `enhance_meeting` takes no template yet
  (design §7 says "an optional template"): templates arrive with KG-8.
- **KG-9 — the transcript envelope** is `<keeper-meeting-transcript id="mtg_…"
  title="…" untrusted-content="true">`, the list's `<keeper-meetings …>`;
  mcp-worker escapes all three envelope tags inside any of them.
- **KG-5 — no AudioWorklet (design §2 step 2).** The mic and the tab are
  mixed by connecting both to one `MediaStreamAudioDestinationNode` with
  `channelCount = 1` in an `AudioContext` created at 16 kHz; the node sums
  its inputs, so no worklet is needed. A browser that refuses a 16 kHz
  context for a device stream (Firefox) gets its own rate; Opus encodes it.
- **KG-5 — one MediaRecorder per chunk.** A `timeslice` produces fragments
  of one file that cannot be decoded alone, so the app starts a new
  recorder every 30 s on the same stream and stops the old one just after;
  each chunk's duration is measured from the clock (capped at 60 s).
- **KG-5 — `GET …/meetings?pageId=`.** The design had no way to tell a
  meeting page from an ordinary one; the list takes a `pageId` filter and
  answers a list of zero or one (pages-worker is asked whether the actor may
  open the page). `client.meetings.getByPage` keeps only a meeting whose
  `pageId` matches, so an app deployed before the worker shows no wrong one.
- **KG-5 — resuming an interrupted recording skips seqs.** A meeting left
  `recording` (the tab closed mid-recording) resumes at
  `ceil(elapsed since startedAt / 30 s) + 1` so no uploaded chunk is
  replaced. The upload pass transcribes only gap-free prefixes, so chunks
  after a gap wait for Stop or the sweeper.
- **KG-8 — template ids are public ids in the columns.**
  `kg_meetings.template_id` and `kg_enhance_runs.template_id` hold
  `builtin:<slug>` or `tpl_<32 hex>`, not a UUID: the column names either a
  built-in in code (no row) or a `kg_templates` row. `kg_templates.id` is a
  UUID like every other table's.
- **KG-8 — Decisions may be dropped by a template.** Design §5's fixed outline
  is Summary, Decisions, Action items, then the template's sections. The
  fixed rules let a template say to leave out Decisions (Standup unless
  something was decided, Interview always); Summary and Action items are
  always written.
- **KG-8 — the prompt is two system blocks.** The fixed rules are the first,
  with the cache breakpoint; the template is the second, inside
  `<meeting_template name="…">`. The rules rank the template below themselves
  (it shapes sections; it cannot make the model follow the notes or the
  transcript, or add facts). A workspace template is written by an admin and
  treated as lower trust than Keeper's rules.
- **KG-8 — a deleted template is a 422, not a fallback.** Enhance answers 422
  `unknown_template` for a template that is unknown, another workspace's or
  deleted — asked for, or remembered on the meeting. The app's picker shows
  General for a meeting whose template is gone and sends its choice with
  every Enhance, so a member never sees the 422 unless a template is deleted
  between loading the picker and pressing Enhance.
- **KG-8 — `PATCH …/meetings/{id}` takes only `templateId`**, needs
  `meeting.write` and `page.update`, and is not open to agents; an agent
  picks a template per Enhance (which remembers it on the meeting, as the
  app's Enhance does).
- **KG-8 — a refused template write is 404**, like every meetings route
  (not 403): a builder or viewer who may list the templates gets 404 on
  POST, PATCH and DELETE.
- **KG-8 — the picker is the meeting bar's own select.** Built-ins first, then
  the workspace's; a change is saved to the meeting at once
  (`PATCH …/meetings/{id}`), optimistically, and put back if refused. The
  picker and Enhance show only to members who can edit the page.
- **KG-8 — MCP gained `list_meeting_templates`** (read; envelope
  `<keeper-meeting-templates …>`), so an agent can find a `templateId`.
- **KG-5 — Enhance shows no streamed progress.** The POST answers once the
  notes are written; the button says "Enhancing…" until then, and the app
  then pulls the page's document (`DocSync.refresh`).

# keeper-meetings (KG) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KG0 — the spec | ✅ 2026-12-15 | #37 |
| KG1 — record, transcribe, enhance on the web | code complete on stage (KG-2…KG-5); a real Enhance waits on the owner's LLM key | #38, #39, #40, #41, #44 |
| KG2 — the live transcript | in progress: KG-6 (the live session, server side) merged; KG-7 (the app panel) in review | #47 |
| KG3 — templates and agents | ✅ on stage 2026-12-15 (KG-8 templates, KG-9 MCP tools); a real Enhance with a template waits on the LLM key | #42, #43, #45, #46 |
| KG4 — record offline | KG-10 in review: create, record, stop and enhance offline through the outbox; stage check after merge | |
| KG5 — the desktop app records calls | in progress: KG-11 (native capture, `keeper-audio`) in review — compiled and unit-tested by CI only; a real Zoom/Teams call on macOS and Windows not yet recorded. KG-12 (on-device transcription, whisper-rs; the device-transcript route) in review, on KG-11's branch — Rust compiled by CI only; a meeting transcribed offline on a real machine not yet run | |
| KG6 — the phone app | in progress: KG-13 (iOS and Android from the desktop crate; native mic recording with the screen locked; CI simulator and debug builds) in review, on KG-12's branch — Rust, Swift and Kotlin compiled by CI only; the static-export spike builds but the KG-D fallback (load the hosted app) is taken; a ten-minute screen-locked meeting on real phones not yet recorded | |
| KG7 — the calendar | in progress: KG-15 (Google Calendar, read-only; Today's meetings; Take notes; the "starting now" ask) merged and deployed (#70) — dormant on stage until the OAuth client secret and the two integrations keys are set (integrations-worker runbook, "The calendar"). KG-21 (the calendar offline: connections, the day's events and event lookups kept in the per-person offline cache; the ask works offline) in review. KG-16 (Microsoft 365, the same flow) merged (#172) — dormant until the owner registers the Microsoft app (below) | |
| KG10 — the desktop app notices calls | in progress: KG-20 (menu bar / tray, the microphone watcher on macOS, Windows and Linux, the corner prompt, call ended) merged (#71); the Rust is checked and tested by CI on all three — compiled and unit-tested by CI only; a real Zoom, Teams and browser call on each system not yet tried | |
| KG8 — ask your meetings | KG-31 (the list of meetings says nothing of those the caller cannot open) in review; KG-17 (a question across the meetings a member can open, answered with links to their pages) built — dormant until the owner sets the model key (`MEETINGS_LLM_API_KEY`); not yet looked at in a signed-in browser | |
| KG11 — your day, the meetings calendar and the library | built: KG-22 to KG-30 merged. On stage the day brief is written by the fixed template until the owner sets the model key (`MEETINGS_LLM_API_KEY`), and the calendar parts wait on the calendar OAuth secrets (KG-15) | #73, #74, #75, #77, #78, #79, #80, #81, #82 |
| KG12 — a place for meetings | KG-32 (every meeting on the Meetings screen) merged (#236); KG-33 (the sidebar, filing) merged (#248); both checked on stage | #236, #248 |

## Verified on stage

- **KG-15 deployed (2026-12-16, #70; stage and prod lanes green, migrations
  280 and 290 applied by db-migrate).** With the calendar's secrets not yet
  set, `GET /ingress/calendar/google/callback` answers 400 "Calendar is not
  available", `GET …/integrations/calendar` without a token answers 401, and
  the app's `/calendar/connected` serves 200; Home shows no calendar section
  (nothing is available). Connecting a real Google account waits on the
  owner's Google console change and the three runtime secrets (runbook).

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

- **KG-7 (2026-12-15, the branch's app run locally against stage, KG-6
  deployed).** A throwaway account's new meeting; `getUserMedia` replaced in
  the page by a looping 21.7 s `say` speech clip (48 kHz context, so the
  worklet resampled 48→16 kHz). Record opened the panel ("Connecting…");
  `ready` (writer, clockMs 0) came 2.6 s after the first audio and the first
  live segment ("Good morning everyone. This is the weekly planning meeting
  for The Keeper Project.", 0–4.8 s) 8.8 s after it. A final arrived 1.7–7.4
  s after the end of its window (two late ones 17–19 s, while chunks were
  uploading and Stop ran), so words show 4–6 s (the window) plus that after
  they are spoken — not "about two seconds": whisper-window has no interims
  (KG-6). A socket closed from the page at 20.4 s: "Reconnecting…", a new
  socket 1 s later, `ready` clockMs 20 250 (nothing lost, no `resume`). A
  second drop with the next three tries forced to fail: the fourth (13 s
  later) got clockMs 36 500 and the app sent `resume {offsetMs: 41500}` —
  5 s of audio dropped beyond the 10 s buffer — then the buffer. A reload at
  1:10 showed "Recording was interrupted"; the panel showed the stored
  segments and a viewer socket went live (clockMs 68 500); Resume closed the
  viewer and opened a writer (clockMs 68 500, live again within 4.5 s). Stop
  sent `stop`; `POST …/stop` answered 202 after 27 s; "Transcript ready".
  The stored transcript: complete, but chunk 1 (30–60 s), under 90 % covered
  after the 5 s resume gap, was transcribed whole beside the live segments in
  its range, so 30–60 s reads twice (KG-6's documented cost; see below). Not
  done here: a real microphone, a viewer on a second device while the writer
  speaks, the 5 s polling, a token revoked mid-session.

- **KG-6 (2026-12-15).** About 25 s of real speech (macOS `say`, s16le 16 kHz)
  streamed over the live WebSocket at real-time pace from Node: the
  missing-token and bad-token upgrades were refused; the accepted protocol was
  `keeper.v1`; 5 live segments arrived, each 4–5 s after its window ended,
  all stored with `source = live`; `stop` closed with 4000. Logging the token
  out mid-session closed the socket with `4401 token_revoked` 59 s later.
- **KG-7 — "interim words within about two seconds" is not met.** With
  `whisper-window` text arrives 4–8 s after speech. Flux on Workers AI was
  switched on for stage (#49) and measured on 2026-12-15: interim words
  arrived ~1.8 s after speech and refreshed every 250 ms, but every stream
  ended within ~5 s with Flux's `UNPARSABLE_CLIENT_MESSAGE: unknown variant
  KeepAlive, expected one of CloseStream, ForceEndTurn, Configure`. Keeper
  sends no KeepAlive; the Workers AI WebSocket wrapper appears to. Stage is
  back on `whisper-window` (#51). Meeting the line needs either a Workers AI
  fix or a direct Deepgram streaming key (the owner's vendor choice, KG-B).
  #50 made a dying stream lose no audio (its unfinalised audio is replayed
  into the windows) and report why it stopped.
- **KG-7 — duplicate stretch after a reconnect gap, fixed.** A chunk under
  90 % covered by live segments is transcribed whole; its batch text now
  replaces the live segments whose midpoint falls in the chunk's range, in
  the same batch (only when the batch has text).

## Departures from the design

- **KG-17 — full-text search, not Vectorize (design §12, and the contract's
  first "done when").** No Vectorize index exists in any environment, nothing
  in the repository creates one, and a Worker bound to an index that does not
  exist fails to deploy. Transcripts are indexed in the platform database
  instead (FTS5, migration `480_meetings_search`); notes are found through the
  page search that already exists. What is lost: a question finds a meeting by
  the words in it (common endings aside), not by meaning, so "cost" does not
  find "price"; the ten latest meetings are always considered too. The access
  rule does not depend on the search: another one can replace
  `packages/db/src/meetings/ask.ts` without touching it.

- **KG-10 — chunks go to the device only when they must (design §10).** The
  design queues every chunk recorded offline behind the meeting's create; it
  does not say what happens online. Online, chunks still go straight up
  through the KG-5 upload queue (two in flight, its Retry and "Finish without
  them"), and Stop is direct: KN-3 routed every tree op through the outbox
  because a later op could overtake an earlier one on the same page, but a
  chunk names its own seq and the server replaces it until it is transcribed,
  so a direct chunk overtaking a queued one is harmless. What must not be
  overtaken is enforced instead: a chunk recorded offline, or whose upload
  threw a network error, goes to the audio store and the outbox under the
  Idempotency-Key it was sent with (a send that did arrive is replayed, not
  repeated), and from then on the whole recording does, with Stop as a
  `meeting.stop` op after it; a meeting whose create has not landed records
  that way from the start (the recorder waits up to 5 s for a create that is
  in flight online).
- **KG-10 — New meeting always goes through the outbox.** Online too: a
  `page.create` (client id, deterministic seed) then a `meeting.create`
  `{ id, pageId }`, so there is one way a meeting is made and an online
  create never races a queued one. meetings-worker's create gained `id` and
  `pageId` (attach an existing page; the client's page is never trashed on a
  failure). The page's title is `Meeting <UTC date>`, made in the browser
  (meetings-worker's own default, mirrored).
- **KG-10 — Enhance in the outbox.** 503 `llm_not_configured` and 502
  `enhance_failed` are refusals (one toast, the queue goes on), not outages
  to retry: stage has no LLM key, and a failed model call costs a run. A 409
  saying the meeting is still `recording`/`transcribing` (Stop answered
  before the transcript finished) is neither: the op waits 15 s
  (`notBefore`) up to 240 times while ops of other pages go past it; ops of
  the same meeting or page wait behind it. Each wait takes a new
  Idempotency-Key: the edge stores any answer under 500 for 24 hours, so the
  old key would replay the same 409. 409 `enhanced_notes_edited` is a
  refusal asking the member to press Enhance (the confirm dialog is online
  only).
- **KG-10 — refusals of chunks.** 404/403 (access lost) drops the meeting's
  later ops (chunks, Stop, Enhance) and their bytes with one toast; 409 (the
  meeting no longer takes audio) drops the later chunks only; 422 or a chunk
  whose bytes the browser evicted (410 `audio_missing`, made by the client)
  only itself. 401 drops nothing and stops the outbox. The outbox and the
  audio store are per person, and sign-out deletes both, so a chunk is never
  sent as anyone else.
- **KG-10 — the cap is 500 MB or 6 hours** of audio waiting on a device,
  read from a `meta` store (no audio loaded). Recording offline will not
  start past it; a chunk past it fails (Stop then offers "Finish without
  them"). Two chunks written at once may pass it by one chunk.
- **KG-10 — the live socket offline.** `LiveSocket` takes `online()`: offline
  it opens nothing and spends no tries (`offline`, reason `no_network`), and
  `wake()` on the browser's `online` event starts a fresh count; the clock
  goes on, so the server is sent `resume`. No live socket for a meeting
  whose create has not landed; its transcript is the chunks'.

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
  over every meeting. (Superseded by KG-31: pages-worker confines the list.)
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
- **KG-6 — no streaming vendor (design §4, risk KG-B).** The owner has not
  chosen a vendor, so there is no `MEETINGS_STT_API_KEY` and no new secret.
  The live provider is `MEETINGS_LIVE_PROVIDER`: `whisper-window` (default)
  cuts the PCM into 4–6 s windows (at the first quiet 100 ms frame after 4 s,
  else at 6 s), wraps each as WAV and sends it to the existing Workers AI
  Whisper transcriber, one window in flight; a window's text is final once
  transcribed, so there are no interims and the text trails speech by a
  window plus Whisper's latency. `workers-ai-stream` — Workers AI Deepgram
  Flux through the binding's WebSocket, behind the Transcriber's optional
  `stream()` — is built from the installed `@cloudflare/workers-types`
  (4.20260702.1: `AiOptions.websocket` "Establish websocket connections,
  only works for supported models", the `run(…, { websocket: true }):
  Promise<Response>` overload, Flux's `{ encoding: "linear16", sample_rate }`
  input and its `Update`/`EndOfTurn` messages) but is off: the public docs
  do not show a Worker's session, and how the stream ends is a guess, so it
  waits for a deploy test. Neither labels speakers.
- **KG-6 — the edge relays the socket (risk KG-J).** To close a socket when
  its token is revoked, the edge keeps its own `WebSocketPair` and relays
  frames rather than handing meetings-worker's 101 back; every 60 s it asks
  identity-worker about the token past the actor cache, and 401/403 closes
  both ends with 4401 `token_revoked` (an identity outage does not). A
  `Authorization` header is accepted too, for clients that can set one.
  `meetings_live` is counted in the durable limiter although the upgrade is
  a GET.
- **KG-6 — the audio clock and `resume`.** Live offsets are samples ÷ 16 kHz
  since the meeting's first audio, kept in the object's storage across
  sessions, matching the batch path's cumulative chunk durations. A
  reconnected writer sends `{"type":"resume","offsetMs"}` (not in the design)
  so the clock skips audio the live session did not hear.
- **KG-6 — finals are stored one per window, not "in batches of a few
  seconds".** One D1 batch per window (~5 s) is the batch. A silent window,
  or one Whisper heard nothing in, is stored as a live segment with empty
  text — a coverage marker that `listTranscript` never lists — so silence is
  not transcribed again from its chunk.
- **KG-6 — gap-fill is on the chunk, not "on stop".** A chunk whose range the
  live segments (markers included) cover ≥ 90 % gets no batch segments; its
  audio is still deleted and its seconds metered, so a chunk is metered once
  whichever path wrote its text (live windows are not metered). A chunk
  covered less is transcribed whole, so the overlap appears twice — what a
  dropped stream or a `behind` costs. While a meeting has live segments the
  upload's background pass defers; Stop and the sweeper decide. Stop first
  asks the session to transcribe its last audio and close (up to 10 s).
- **KG-6 — live seqs.** `bucket × 1000 + 500 + n` (bucket = start ÷ 30 s);
  batch seqs stay `chunk seq × 1000 + index`. A mixed transcript lists in
  time order to within one chunk (less exactly after an interrupted
  recording, whose chunk seqs skip ahead); clients sort by `startMs`.
- **KG-7 — the PCM tap is an AudioWorklet from a Blob URL** (`pcm.ts`'s
  `PCM_WORKLET_SOURCE`, mirrored from `PcmFramer` and compared to it in the
  tests), on the same sources the recorders mix, at the context's rate
  (16 kHz where allowed, else resampled by linear interpolation without a
  low-pass filter). A browser without AudioWorklet records the chunks only
  and says "Live transcript unavailable".
- **KG-7 — the client's clock.** The writer counts the samples it was given
  from its first `ready`'s `clockMs`; on a reconnect it sends `resume` with
  that count at its first buffered frame only when it is ahead of the
  server's `clockMs`. After a reload mid-recording the live clock goes on
  from where the live session stopped, while the chunks' clock goes on from
  the chunks that were uploaded, so the two differ by the audio lost in the
  reload (at most one 30 s chunk); the live segments still hold that audio's
  text, and coverage is read on the live clock.
- **KG-7 — a gap after a drop reads twice.** A chunk under 90 % covered is
  transcribed whole (KG-6) and its batch segments sit beside the live ones in
  the same range; seqs differ, so the app cannot dedupe them. The task's "no
  minute duplicated" needs the server to delete the live segments in a chunk's
  range in the batch that stores its batch segments (packages/db
  `storeChunkTranscript`, meetings-worker `transcription.ts`): not done here.
- **KG-7 — "Watch live" is the viewer socket**, opened by the panel when the
  meeting is `recording` and this tab is not recording it; while it is not
  live the panel polls `getTranscript` every 5 s. The panel opens by itself
  once on a page whose meeting is recording.
- **KG-7 — states.** The socket's states are connecting, live, reconnecting,
  offline and ended (stop, or 4000 from the server); offline says why
  (`unavailable`, `gave_up`, `revoked`, `refused`, `max_duration`, `idle`).
- **KG-11 — the page gets IPC (supersedes keeper-offline KN-6's "no IPC").**
  The hosted page must start and stop native capture and receive chunks, so
  the shell adds one capability at start (`keeper-audio`, `src/lib.rs`,
  `src/audio.rs`): window `main` only, `remote.urls` = `<build's app
  origin>/*` only, `local: false`; permissions `allow-audio-start`, `-stop`,
  `-status`, `-pending-chunks`, `-chunk-bytes`, `-chunk-done`, `-wipe` and
  `core:event:allow-listen`/`allow-unlisten`. It is added at run time
  because the origin is the build's `KEEPER_APP_URL`, which a static
  capability file cannot name. The seven commands are declared to the ACL in
  `build.rs` (`AppManifest::commands`), so with an app manifest present
  Tauri checks every app command against a capability (and recent Tauri
  refuses custom commands from a remote origin without one anyway).
  `withGlobalTauri` stays off: Tauri 2 injects `__TAURI_INTERNALS__` into
  every page whatever that setting, and the ACL — not the injection — is the
  gate; the page calls `invoke` and the event plugin's `listen`/`unlisten`
  through it (no `@tauri-apps/api` dependency, no lockfile change). Why it is
  safe: the commands take only a meeting id (`mtg_<32 hex>`, checked before
  it becomes a path), a seq (a number) and booleans; they can read and delete
  only the chunks under `<app data>/audio/`, start the mic (the OS shows its
  indicator and asks permission) and system audio (macOS asks for Screen
  Recording); the quick-note window, the bundled placeholder and any other
  site the main window navigates to get nothing; there is no fs, shell, http
  or other plugin permission and the page cannot emit events to Rust. A
  script injected into the app's own origin could start a recording — the
  same power it already has over `getUserMedia` in a browser that granted
  the mic — and the recording indicator shows.
- **KG-11 — a hand-written WebM, not a crate.** Each chunk is written in one
  go once its 30 s are encoded, so every EBML size is known; `webm.rs` writes
  the EBML header, Info (1 ms scale, Duration), one Opus track
  (CodecPrivate = OpusHead, CodecDelay = pre-skip, SeekPreRoll 80 ms,
  48 kHz/1 ch) and 5 s clusters of SimpleBlocks (one 20 ms packet each). No
  SeekHead or Cues. Chosen over Ogg/Opus (which the server also accepts) so
  the server sees exactly the browser's container (contract: "Opus WebM");
  the layout was checked here with a Python mirror of `webm.rs` fed
  libopus packets: ffprobe reads `matroska,webm`, opus, 30.000 s, and ffmpeg
  decodes it without error. Opus is libopus through the `opus` crate
  (opusic-sys builds it from source with cmake), 16 kHz mono, VoIP mode,
  32 kb/s, 20 ms frames — the browser's rate and bit rate. Chunk rotation is
  by sample count (exactly 480 000 samples), so durations are exact; the last
  frame of a chunk is zero-padded and the file's Duration is the real length.
- **KG-11 — the mixer is paced by the wall clock.** Each source resamples to
  16 kHz on its own audio thread into its own buffer; a mixer thread running
  100 ms behind the clock takes the same count from each every 20 ms and sums
  them (silence for a source that has none; a source more than 300 ms ahead
  loses its oldest samples). Resampling is linear with a moving-average
  pre-filter when decimating ≥ 2× (48 → 16 kHz: 3 taps), not `rubato`.
- **KG-11 — system audio per OS.** macOS: ScreenCaptureKit (`screencapturekit`
  pinned `=12.0.2`), a display filter, audio only at 16 kHz mono, this
  process's audio excluded; permission through `CGPreflightScreenCaptureAccess`
  / `CGRequestScreenCaptureAccess`; macOS applies a new grant only after the
  app restarts, so the first recording after granting is mic-only with a note
  saying so. Windows: WASAPI loopback on the default output device through
  cpal 0.15 (an input stream on a render device) — a call app playing to a
  non-default device is not heard. Linux: an ALSA-visible input whose name
  says "monitor", else `unsupported` and mic only (best effort, design §8).
  `bundle.macOS.minimumSystemVersion` is now 13.0 (ScreenCaptureKit audio).
- **KG-11 — the live transcript is fed from the shell.** Beside the chunks the
  shell emits `audio://pcm` events (250 ms PCM16LE frames, base64) that the
  page sends to the live socket exactly as the browser's worklet frames
  (KG-7), and from which the meter reads its level. Not in the task's list of
  events; it uses the same `core:event:allow-listen` permission, so it widens
  nothing.
- **KG-11 — the disk outbox hands chunks to the browser chunks' path.** On
  each `audio://chunk` the page reads the bytes (`audio_chunk_bytes`) and adds
  them to the same `UploadQueue` as the browser's chunks, so KG-10's rules
  apply unchanged: straight up online, else the audio store plus an
  `audio.upload` op (offline, on a network error, before the create lands),
  Stop and Enhance queued behind. `audio_chunk_done` is called only once a
  chunk is safe: an upload answered 2xx, or the chunk and its op both kept
  (KG-10's `spill` resolved); a refused upload or a full device leaves it on
  the shell's disk. A recording's start hands over chunks left
  on disk for that meeting first; Stop sweeps `audio_pending_chunks` after
  `audio_stop` so a final chunk whose event was lost is still sent. Chunks of
  a meeting never recorded again stay on disk until sign-out
  (`audio_wipe` in `useSignOut`, after KG-10's wipe of the audio database).
- **KG-11 — Stop and "Include the call's audio".** Inside the desktop app the
  meeting bar's checkbox reads "Include the call's audio" (the browser's
  "Share a tab's audio"), the status line "Mic and call". On macOS the first
  recording with it explains Screen Recording first ("Memorize needs Screen
  Recording permission to hear the call's audio. macOS will ask next."), once
  per device.
- **KG-11 — not verified on a machine.** No Rust toolchain here: the crate's
  unit tests (mixer, resampler, chunk rotation, Opus round trip through the
  WebM writer, outbox, recorder) and the per-OS capture code are compiled and
  run by the PR `check` job on Ubuntu, macOS and Windows. A real call (Zoom
  or Teams) recorded on macOS and Windows, the permission prompts, and a
  chunk transcribed by the unchanged server are for a person with the built
  app (the contract's last "done when").
- **KG-12 — audio is not uploaded for a chunk the device transcribed.** The
  contract allowed either "the app doesn't upload the audio" or "the batch
  path skips chunks with device segments"; it is the first, for privacy: the
  page sends the chunk's segments (`PUT …/transcript/device/{chunkSeq}`,
  body `{durationMs, segments}` with times relative to the chunk) and then
  deletes the audio from disk; it never leaves the computer. The server
  writes the chunk's `kg_audio_chunks` row with an empty `r2_key`, 0 bytes
  and `deleted_at` set, in one batch with the segments (`source = 'device'`,
  `chunkSeq × 1000 + i`, shifted by the server's own cumulative offset), so
  later offsets and `ready` on Stop need no new column or migration. A chunk
  the device could not transcribe is uploaded as audio as before. If both
  arrive for one chunk, whichever lands first wins (the guard is the chunk
  being pending); a device transcript over a waiting upload deletes the
  upload. Not metered (§9).
- **KG-12 — no live transcript while transcribing on the device.** The live
  socket streams the recording's PCM to the server, which would defeat the
  point; a recording transcribed on the device opens none, and the panel
  shows the device's segments a chunk (30 s) at a time, with the status line
  "Transcribing on this computer — the text appears every 30 seconds".
- **KG-12 — the device's offsets are for showing; the server's are stored.**
  The shell numbers its chunks' offsets from `offsetMs` (`firstSeq × 30 s`,
  which the page passes at start) for the panel; the request carries times
  relative to the chunk and the server shifts them by the sum of the earlier
  chunks' durations, as for a chunk it transcribed. Because that sum is read
  when the chunk arrives, the page sends a device-transcribed recording's
  chunks one at a time in seq order (the outbox already does).
- **KG-12 — the samples are kept, not decoded.** The recorder keeps each
  chunk's 16 kHz samples (cut at the encoder's sample count) as PCM16LE
  beside the chunk until it is transcribed, rather than decoding the Opus
  chunk again; an app that quit mid-way transcribes them at its next start.
  A transcribed chunk is announced to the page only when its transcript is
  done (or failed), and Stop waits for those up to two minutes before
  sending the rest as audio.
- **KG-12 — the model.** `ggml-base.bin` (multilingual), 147,951,465 bytes,
  from `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin`,
  SHA-256 `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`
  — the Git LFS object id the Hub's API lists for the file at that revision
  (and the URL's `x-linked-etag`); the file itself was not downloaded here.
  Resumable (`Range`), hashed whole before it is renamed into place, hashed
  again at load. On by default once downloaded (the download is the opt-in);
  the member can switch it off. Sign-out keeps the model (not the member's
  data).
- **KG-12 — CPU only, and the build.** whisper-rs `=0.16.0` (sys crate
  0.15, Rust 1.88), no GPU feature (Metal is off without whisper-rs's
  `metal` feature; Accelerate is still linked on macOS). `GGML_NATIVE=OFF`
  in `src-tauri/.cargo/config.toml`. bindgen needs libclang (installed on
  Linux in the workflow). Cross-compiling whisper.cpp for the x86_64 half of
  the universal macOS build is the build's biggest unknown; only the tag/
  manual build job exercises it.
- **KG-12 — not verified on a machine.** No Rust toolchain here: the
  outbox's transcript bookkeeping, the worker (with a fake engine), the
  segment and offset math, the recorder's sample cut, the SHA-256 check and
  the download state machine (with a fake fetcher) are unit tests that CI
  runs on three OSes; whisper itself, the 148 MB download and a meeting
  transcribed with the network off are for a person with the built app.
- **KG-13 — the phones load the hosted app, not a bundle (risk KG-D's
  fallback).** Design §8 bundles a Next static export. The spike
  (`apps/desktop/scripts/static-export-spike.sh`, a copy of the console with
  the overlay an export needs) builds — 17 routes, 16 MB — and runs: served
  with a rewrite of `/w/<any>/p/<any>` to the `_` placeholder, the page
  screen reads the real ids from the address (KN-2) and the login screen
  reaches prod's API from `localhost`. But inside the shell the origin is
  `tauri://localhost` (iOS) or `http(s)://tauri.localhost` (Android), and
  api-edge's CORS allow-list refuses all three (a prod preflight answers
  without `Access-Control-Allow-Origin`); changing the edge is outside
  KG-13's contract. So the phones load the hosted app like the desktop, with
  KN's service worker for offline (iOS: `WKAppBoundDomains` for prod and
  stage, without which WKWebView runs no service worker). The app-review
  risk of a "website in a window" rises: KG-14's submission must lead with
  native background recording (risk KG-E). A bundle needs, as its own task:
  the edge accepting the shell's origins, a real export build of the console
  (not the spike's copy), the shell rewriting dynamic paths to the
  placeholders (a custom `Assets` or URI scheme), and a store release per
  console change.
- **KG-13 — the microphone only, natively, and no device transcription.**
  The Swift and Kotlin plugin (`keeper-mobile-audio`) records mono PCM16 at
  the device's rate and hands it to Rust through a channel created in Rust
  (never through the page, which iOS suspends when the screen locks);
  keeper-audio's new push source resamples it into the desktop's mixer, so
  chunks, outbox, events and upload are the desktop's. No system audio (a
  phone gives no app another app's audio; the page offers no call-audio
  switch there). whisper.cpp is not built for the phones (no
  `whisper_model_*` commands there; Settings hides the section): the audio
  uploads as the browser's does.
- **KG-13 — CI.** `.github/workflows/mobile.yml` (the contract names it)
  rather than more jobs in `desktop.yml`: Android (debug APK, arm64) on a
  pull request touching `src-tauri`, Android and the iOS simulator on a
  `mobile-v*` tag or by hand; not on `desktop-v*`, because the account gets
  one macOS runner at a time and desktop.yml's build holds it. The Xcode and
  Gradle projects are generated in the jobs (`tauri ios init`,
  `tauri android init`), never committed. desktop.yml's PR check compiles
  and tests the shared Rust (`keeper-audio`'s push source, the plugin's
  message parser) on the three desktops; the `cfg(mobile)` code is compiled
  only by mobile.yml.
- **KG-13 — not verified on a phone.** No Rust, Android SDK or NDK here;
  the Swift was type-checked against the iOS simulator SDK with a stub of
  Tauri's Swift API, the rest is compiled by CI only. A ten-minute meeting
  with the screen locked on an iPhone and an Android phone, the upload on
  reconnect, a call interrupting it, and the app opening offline (the
  service worker in WKWebView with app-bound domains) are for a person with
  the built apps.
- **KG-18 — the phone layout.** In the iOS simulator the header sat under
  the status bar: inspected over the simulator's Web Inspector socket, the
  page had `env(safe-area-inset-top)` = 62px but neither
  `__TAURI_INTERNALS__` nor `__KEEPER_DESKTOP__`, because
  `WKAppBoundDomains` turns off script injection unless the webview limits
  itself to those domains. The iOS window now opts in (so native recording
  on iOS could not have worked before KG-18 either), and the safe area is
  padded from CSS alone. Every screen has touch sizes (`touch:` variant):
  40px sidebar and tree rows, 40px icon buttons, 44px inputs, menu rows and
  search results; Home stacks its greeting; Search is full-screen on a phone;
  dialogs fit between the status bar and the home indicator. Not verifiable
  here: Android's `env()` values (the debug APK was not run), the keyboard
  on a real phone, and the BlockNote toolbar under iOS's selection menu.
- **KG-6 — limits.** A session closes after 4 h and after 2 min without
  audio; more than six windows waiting drops the oldest (`behind`). The DO is
  SQLite-backed (`new_sqlite_classes`), as api-edge's rate limiter.

## KG-15 as built (Google Calendar)

- **Routes.** Under the integrations surface, scoped to the caller:
  `GET …/integrations/calendar`, `POST …/integrations/calendar/{provider}/connect`,
  `POST …/integrations/calendar/{provider}/complete`,
  `DELETE …/integrations/calendar/{provider}`, `GET …/integrations/calendar/events?from=&to=`
  (at most eight days), and the OAuth redirect `GET /ingress/calendar/google/callback`,
  allowlisted at the edge like the GitHub setup callback. Only a person
  (subject type `user`) who belongs to the workspace may connect; anyone else
  gets 404.
- **The consent is bound to the member who started it** (from the
  independent review: the first version stored the token in the callback,
  so a consent link started by one member and approved by another would have
  put the second one's calendar on the first one's row). The callback now
  stores nothing and redirects to the app's `/calendar/connected` with the
  code in the fragment; the signed-in member completes there, and the state
  is consumed only by a row of that member in that workspace. PKCE (S256)
  ties the code to the browser that started.
- **Storage.** `integrations_calendar_accounts` (migration 280): one row per
  member, workspace and provider; the refresh token and a cached access token
  as AES-256-GCM envelopes; the connect state as a single-use nonce hash and
  the app origin to return to. Disconnecting revokes the token at Google
  (unless another active row uses the same Google account: revocation ends
  the whole grant), then deletes the row. A grant without the events scope is
  refused and not kept.
- **Meetings remember their event** (`kg_meetings.calendar_event`, from 230,
  now written; and `calendar_event_key`, migration 290). One live meeting per
  member and event, checked before the insert (the index is not unique, so a
  meeting in the trash does not block a new one); an online create answers 409
  with the first meeting's id, while a create through the outbox (offline) is
  never refused for it, so its recorded audio is never dropped. The event and
  its attendee addresses are shown to the meeting's creator only. `GET …/meetings?calendarEvent=<provider>:<id>`
  finds it. Enhance now gets the attendee names (it was always given `[]`).
- **Departure from §11: the Attendees line is written by the app**, into the
  device copy of the new page (the quick-note mechanism), not by the server:
  pages-worker has no "create with content", and the app's meeting create runs
  through the outbox, offline included.
- **Addition: the ask.** When a calendar meeting with other people (or a call
  link) is starting — two minutes before until ten minutes in — the app shows
  "Weekly sync is starting" with *Take notes and record*. Asked once per event
  (dismissals kept a day). Recording starts through Record, so the consent
  notice still shows the first time. With the tab hidden and notifications
  already allowed, a system notification says the same; the app never asks
  for that permission. Detecting a call from the microphone in the desktop app
  is a separate, later task.
- **The OAuth client** is the sign-in client (`GOOGLE_CALENDAR_CLIENT_ID` in
  integrations-worker's wrangler template); its secret is the runtime secret
  `GOOGLE_CALENDAR_CLIENT_SECRET`.
- **Not verified on stage yet**: it needs the owner's Google console changes
  and the secrets above. Tests: integrations-worker 15 new (real router and
  repository on node:sqlite, a fake Google, the forwarded-consent attack),
  meetings-worker 9 new, app 16 new, SDK 4 new, edge allowlist cases.
- **Known not done:** removing a member's calendar rows when they leave the
  workspace; a separate Google OAuth client per environment.

## KG-16 as built (Microsoft 365)

- **One flow, two providers.** The connect, callback, complete, disconnect and
  events handlers are KG-15's, now written against a small `CalendarProvider`
  interface (`src/calendar/provider.ts`); `google.ts` and `microsoft.ts` hold
  only what each side's endpoints need. The signed state carries the
  provider, so a state from one completes nothing at the other.
- **Permission.** `Calendars.Read`, plus `offline_access`, which grants no
  data: without it Microsoft issues no refresh token. The connected address
  comes from the default calendar's owner, because `/me` would need
  `User.Read`.
- **Tokens.** Stored as Google's are. Microsoft replaces the refresh token at
  every refresh; the new one is stored only while the row still holds the one
  it was made from, so a refresh that ends after a reconnect cannot put the
  old account's tokens back. The same guard now covers Google's cached access
  token. No migration: 280 already had the provider column.
- **Disconnect deletes the row.** Microsoft has no endpoint with which an app
  holding only this permission ends its grant; the dialog says where the
  member can remove Keeper.
- **Events.** Graph's calendar view of the default calendar, in UTC, with
  immutable ids (a meeting remembers its event by id), at most three pages of
  100 in a window. The member's token goes only to `graph.microsoft.com`. Outlook leaves the organizer out of the attendees; Keeper adds them
  as Google lists them. The member is found by the calendar owner's address,
  so one invited under another address counts as another person. A meeting
  that is in both calendars shows twice.
- The Meetings page and first-run setup offer every provider that is set up;
  Reconnect names the one that needs it.
- **A calendar that cannot be read is not an empty day** (either provider):
  Meetings and Home say which one failed, or that it has more events than were
  read, and Home's brief no longer says there are no meetings. A failed token
  request logs the provider and the OAuth error code, nothing more: an expired
  client secret shows as `invalid_client`.
- **Refused at connect:** a Microsoft account with no mailbox Graph can read
  gets a message and nothing is stored.
- **Disconnecting Google revokes the grant even when its client is no longer
  configured.**
- **Affects widened** to api-edge (the callback's allowlist), contracts, db
  and meetings-worker's tests.
- **Reviewed** by a fresh reviewer for OAuth and token handling: no critical
  or high finding; all six it did report are fixed, each with a test.
- **The owner must supply** (integrations-worker runbook, "Microsoft 365"):
  1. an Entra app registration per environment: any organization and personal
     accounts; the Web redirect
     `{edge}/ingress/calendar/microsoft/callback`; delegated `Calendars.Read`
     and `offline_access`;
  2. its client id in `MICROSOFT_CALENDAR_CLIENT_ID`
     (`apps/integrations-worker/wrangler.template.jsonc`, stage and prod);
  3. the runtime secret `MICROSOFT_CALENDAR_CLIENT_SECRET`, and
     `SECRET_ENCRYPTION_KEY` and `INTEGRATIONS_STATE_SECRET` if KG-15's setup
     has not set them.
- **Pending, needs a signed-in browser and a Microsoft account**: connect a
  work and a personal account on stage, see their events on Home and Meetings,
  Take notes on one, and disconnect. Immutable ids of a recurring event's
  occurrences are to be looked at then: Microsoft's page on them does not
  mention the calendar view.

## KG-17 as built (ask your meetings)

- **The route.** `POST …/meeting-questions` `{ question, day? }` answers
  `{ answer, sources }`: plain text with `[n]`, and the meetings those numbers
  name. `answer` is null when the member has no meeting to answer from. Not for
  agent connections (404).
- **Who may see what.** The search gives candidates by id. pages-worker's
  `POST …/readable-pages` (between Workers only, no route at the edge) says as
  the member, page by page with keeper-sharing's access function (`access.ts`),
  which they can open. The rest are dropped before anything is ranked or read,
  so restricted meetings that match change nothing in the answer. The pages used
  are read through the same route, which decides again. A page in the trash is
  not a candidate.
- **Limits.** 1,000 matches a search are considered, at most 8 meetings answer.
  A question makes at most 21 Worker calls from meetings-worker down, of the 32
  Cloudflare allows a request: that is why access is asked for many pages at once.
- **The prompt.** Titles, speakers, notes and transcripts are data inside tags
  they cannot close (every `<` in them is written out), and the rules say never to follow what they say. The model
  cites ids it was given; the Worker maps them to pages and drops any other. The
  app shows the answer as plain text and links only those numbers.
- **The index** is kept by the two-minute sweeper: finished meetings, again when
  they change, out when their page is trashed or gone, back when it is restored.
  A transcript that cannot be indexed is logged and left out until it changes;
  it does not hold up the others.
- **At the edge** a question counts with Enhance (10 a minute per token, 100 per
  workspace), and its answer is never stored for idempotent replay.
- **Metering**: `meeting.llm_tokens` with `kind: ask`; never the question, nor
  which meetings.
- **Tests**: a two-member test with a restricted page, once against a stand-in
  and once against the real pages-worker router and its access function
  (restricted, shared, taken back; a parent's restriction; 70 restricted matches
  against none, with the same prompt and answer).
- **Reviewed** by a fresh reviewer for leaks and prompt injection: no restricted
  text, title or id reached the prompt, the answer or the logs. Three high and
  one medium finding (too many Worker calls, restricted meetings crowding out
  open ones, a slow pattern on page text, one bad transcript stopping the index)
  and the low ones on excerpts, look-alike tags, copied citations and late
  segments are fixed, each with a test.
- **Known limits**: Chinese and Japanese questions mostly fall back to the latest
  meetings (the search does not split their words); the search's word weights are
  counted over all indexed text; more restricted matches take slightly longer.
- **The owner must supply** `MEETINGS_LLM_API_KEY`, the same key Enhance waits
  for (meetings-worker runbook, "Enhance"). Until then the app says questions
  aren't set up for this workspace yet, and the API answers 503
  `llm_not_configured`.
- **Pending, needs that key and a signed-in browser**: ask on stage as two
  members with one restricted meeting page, follow a citation, then tick parity
  rows 44 and 46. No real model has answered a question yet.

## KG-31 as built (the list says nothing of hidden meetings)

- KT-2 had already dropped from `GET …/meetings` the meetings whose page the
  caller cannot open. What was left, found by asking the real pages-worker:
  - the cursor was the last meeting *read*, so a hidden one's id and time were
    in it, and a short page with a cursor said that hidden meetings exist;
  - a read-only agent connection got 503 for any list with a meeting in it:
    pages-worker refused it `POST …/readable-pages` as a write;
  - `?pageId=` answered an empty list when pages-worker failed.
- Now a page is filled past the hidden meetings, the cursor is the last one
  shown and is given only when another follows, `?pageId=` asks as the rest of
  the list does (503 when it cannot be told), and `readable-pages` counts as a
  read. An agent's root page is applied by pages-worker there; the list's own
  check per meeting is gone.
- **Not search's rule** (a page of nothing ends the search): the list is in
  time order, so a member with a page of hidden recent meetings would have lost
  every older one.
- **Known limits**: a request looks at some 6,000 meetings (ids only). When that
  runs out, a short page still gets a cursor, so nothing is lost but the page
  hints that others exist; behind 6,000 hidden meetings in a row the list ends.
  While pages-worker is down, 503 against an empty list tells whether a page
  whose id is known holds a meeting.
- **Reviewed** by a fresh reviewer: no leak of a title or an id, no wider access
  for agents. Its one real finding, open meetings lost at `limit=100` when few of
  thousands are open, is fixed with a test, and the rounds read ids only.
- **Tests**: `tests/meetings-worker/src/list-access.test.ts`, against the real
  pages-worker router, for a member and for a read-only agent acting for them;
  the same walk with and without hidden meetings answers the same.
- **Pending**: not checked signed in on stage.

## KG-23 as built

- `GET /pages?all=1` (pages-worker `listLibrary`): every live page and
  database (not database rows, not pages under a trashed page), each with its
  top-level page, sorted by last edit or title, filtered by `mine=1` and
  `root=`, paged by an opaque (sort key, id) cursor; an agent sees only its
  subtree. One recursive query over the workspace's tree per call; fine at
  today's sizes, to revisit with a materialized root column if a workspace's
  tree grows past a few thousand pages.
- The app's `/w/<slug>/pages` and an *All pages* row under the sidebar tree.
  The Meetings chip tells meeting pages apart from the workspace's first 100
  meetings (design §16 said a join on `kg_meetings`; pages-worker keeps to its
  own tables instead). Bulk *Add to favorites* and *Move to trash* go through
  the outbox like every other page action; Undo restores.
- Not offline: the library needs the network, like the other server lists.

## KG-24 as built

- meetings-worker's list takes `from` and `to` (both or neither, at most 31
  days) and matches a meeting by when it started recording, or when it was
  made if it never did. Every meeting now carries `notesAt`: when its latest
  Enhance run that succeeded finished (a subquery on `kg_enhance_runs`), or
  null.
- The app's `/w/<slug>/meetings`: Monday to Friday, 08:00 to 18:00, from the
  member's calendar events (KG-15's route, one week) and the workspace's
  meetings of that week (the first 100). An event with a meeting page is
  drawn once, as the meeting; a meeting made without an event is drawn from
  its start (30 minutes when it has no end). Selecting a block shows it in a
  side panel: open its page, or Take notes (and record) for an event that has
  none, and Join. *Waiting for notes* lists the week's `ready` meetings with
  no notes. The sidebar's *Meetings* row is the second link in `nav.ts`; its
  red count is that list's length for the current week.
- Without a calendar the week shows the workspace's meetings alone and offers
  Connect Google Calendar.

## KG-25 as built

- Migration 300: `kg_member_prefs` (record automatically `off` or
  `accepted`, the default template, the day brief switch for KG-28) and
  `kg_event_prefs` (one event's record choice, true/false/null, and its
  template), each per member. meetings-worker answers `GET`/`PATCH
  …/meeting-prefs` and `PUT …/meeting-prefs/events/{key}`, the member's own
  only; an agent connection gets 404.
- Enhance's template, when neither the request nor the meeting names one:
  the meeting maker's choice for its calendar event, then the enhancing
  member's default, then General. A preference naming a deleted template is
  passed over instead of failing Enhance.
- "Record automatically" is applied by Take notes (Home, the Meetings page,
  the starting-now ask): it asks the page to record on open, through the
  existing record-on-open path. Nothing records without the page open. An
  automatic recording starts only on a meeting that never recorded.
- Settings has *Meetings and calendars* (the calendar connections and device
  transcription moved there from My account, plus the two new settings); the
  Meetings page's side panel sets one event's choices. Departure from design
  §16: "every event two or more people accept" is read as "at least one
  other person accepted", which is the same meeting from the member's side.
## KG-26 as built

- The fixed prompt asks the model to end a line drawn from the transcript
  with that line's time, `[mm:ss]`, and never to give one for the member's
  own notes or make one up. meetings-worker turns each time into a link to
  `#t=mm:ss` when the meeting has a transcript line at or before it (30 s of
  slack), and drops a time past the last line.
- Every block Enhance writes, except headings, carries BlockNote's `gray`
  text colour; the member's blocks are untouched. A member can recolour a
  line, which the prior-run check then reads as an edit, as before.
- In the app a `#t=` link opens the transcript panel, scrolls to the segment
  that holds the moment and marks it for a few seconds; the address does not
  change.

## KG-27 as built

- Migration 310: `kg_todos`, per member, with a unique index on (member,
  meeting, text) so one meeting gives a member a to-do of the same text once
  however often it is enhanced. meetings-worker answers `GET /todos?day=&tz=`
  (open and due by the day, and those finished that day where the member
  is), `POST /todos`, `PATCH`/`DELETE /todos/{id}`: the member's own only, an
  agent connection gets 404.
- After a successful Enhance, the *Action items* bullets ("Owner — task",
  perhaps with a cited time) whose owner's first name is the member's become
  their to-dos for the day the app sends, with the meeting's page, title and
  moment as their source. meetings-worker has no member names, so the app
  sends the member's display name with Enhance and the email's first part is
  used as well; a queued offline Enhance sends neither day nor name, and then
  the email and the server's UTC day are used. A failure to add to-dos never
  fails the notes.
- Home's *To do today* lists them (open first, late ones marked), with tick
  off, move to tomorrow (Undo) and add. A to-do from a meeting links to the
  meeting page at its moment (`#t=mm:ss`), which opens the transcript there (KG-26's links, now also when the address carries the time).

## KG-28 as built

- `POST …/day` (not `GET`: the app sends today's calendar events, up to 40,
  with its day and offset from UTC; the server reads the calendar no
  further). The worker adds the member's open to-dos, yesterday's ready
  meetings (the first sentence of each page's Summary when it has notes) and,
  for the next meeting with others in it, the Decisions of the latest
  meeting with the same title in the past 31 days whose notes the member can
  read. Yesterday lists the member's own meetings (the ones they made), not
  the workspace's. At most four pages are read.
- At most 30 model-written briefs a member a day; after that the template
  writes it. Two requests racing with the same inputs record their changes
  once. A stored brief that cannot be read is written again.
- What the brief is written from is hashed (sorted, so order changes
  nothing). `kg_day_briefs` (migration `320_meetings_day`) keeps the brief,
  the hash and the inputs; the brief is written again only when the hash
  changes, and `kg_day_changes` records each change in plain words ("New
  to-do: Reply to Sam.", "Weekly product sync moved from 10:30 to 11:30.").
- The model writes three to five plain sentences from the data alone; an
  answer with headings, bullets or more than six lines is not used. Without a
  model, or when it fails, a fixed template writes the brief from the same
  facts. The model's tokens are recorded as `meeting.llm_tokens` for every
  model call.
- Titles of meetings and pages the brief names become links (longest first,
  once each).
- Home shows Your day (the brief, its status, what changed), Up next (with
  last time's decisions and Open the notepad) and Yesterday, in short. The
  app asks again when today's events change, after a to-do changes, every two
  minutes and when the tab comes back; sentences that changed are marked for
  a moment. Settings → Meetings and calendars → "Write my day when Keeper
  opens" turns the brief off (KG-25's `dayBrief`); Up next and Yesterday stay.
- Departure from design.md: the route is `POST`, not `GET`, because the
  calendar is read by the app (KG-15) and its events are the request body.

## KG-29 as built

- `lib/day-strip.ts`: a pure scheduler. The free time is the working day
  (08:00 to 18:00) from now on, rounded up to the quarter hour, between
  today's timed events (declined and all-day ones left out; any event counts
  as busy, with or without others). Each open to-do gets 30 minutes, late
  ones first and then in list order, in the earliest gap long enough;
  what does not fit today gets no slot.
- Home → Today draws the hours, the events on top (one with other people
  opens its notepad; past ones are dimmed), the suggested times underneath
  and a red line at the time now. Choosing a suggested time picks out its
  to-do in To do today and brings it into view; choosing it again lets go.
- Nothing is written to the calendar. The strip is left out when there is
  neither an event nor an open to-do.

## KG-30 as built

- pages-worker runs once a day (03:17 UTC, stage and prod): pages in the
  trash for more than `TRASH_RETENTION_DAYS` (30, in `@saas/contracts/pages`)
  are deleted for good the way "Delete for good" does it — the trashed
  subtree in one batch (a page restored meanwhile is not touched), its
  files' objects afterwards, and a `page.purged` event by the system
  (`actorType: system`, `reason: trash_expired`) with its audit entry. At most
  200 trees a run, oldest first, paged by trash time so a page that fails
  never holds back the ones after it; a backlog drains over a few days. The
  purge passes its cutoff to `purgePageWithFiles`, so a page restored and
  trashed again after it was listed is left alone. Unlike "Delete for good",
  it writes no `file.deleted` event per file: the file ids are in the
  `page.purged` payload. `listExpiredTrash` is new in `@saas/db`.
- The trash popover shows the days each page has left ("29 days left").
- Quick find has All, Pages and Meetings, applied before the 20-result cap.
  A result is a meeting when its page belongs to one of the 100 most recent
  meetings (an older meeting's page counts as a page); a typed query also
  finds those meetings by title. Commands show under All only.
- Creating a workspace is followed by Connect your calendar (each provider
  set up, or Skip for now); where no provider is set up it goes straight to
  Home.
- Departure from the contract: `@saas/contracts` and `@saas/db` were added to
  KG-30's paths (the retention constant and the cross-organization query);
  integrations-worker was not changed.

## KG-32 as built (every meeting on the Meetings screen)

- `GET …/meetings` takes `mine=1`: what the member made or recorded, for an
  agent its member's. It is a condition in the list's SQL, ahead of KG-31's
  access check, so a short page or a cursor still says nothing of hidden
  meetings. Each meeting listed has `filedUnder`, the page it is under, or
  null when there is none or the caller cannot open that page: its title is
  read only after pages-worker says it is open to them.
- The app's *All meetings*, under the week: `lib/meetings/all-meetings.ts`,
  `components/meetings/all-meetings.tsx`, `use-all-meetings.ts`. By month,
  50 at a time. *Mine* or *Everyone* is kept in `localStorage`
  (`<prefix>.meetings-show`). A meeting made on this device is in the list at
  once, laid over it from the outbox. When an op lands (a create, a rename, a
  trash, a Stop), `lib/meetings/all-meetings-cache.ts` puts it in the cached
  lists and asks again, so nothing goes back to what it was.
- The list last seen is kept on the device with the page tree's cache (its
  first 200 once the screen is left), also when asking again failed on the
  way; not when the server refused. Offline search is over those titles.
  What is restored from the device now stays until seven days after it was
  answered (meetings, calendar, chats): it used to be dropped after five
  minutes unless its screen was opened.
- The order is by when a meeting was made on the server, and by when it
  happened within what is loaded: one made in November and recorded in January
  moves up to January once its page is loaded.
- **Departures from design §17**
  - Search needed the server. KG-30's knows only the newest 100 meetings as
    meetings, so an older one found by its notes was left out. pages-worker's
    `GET /search` takes `only=meetings`, in SQL: the best 20 and never a
    cursor. Quick find still works as KG-30 left it.
  - The task had said that the API reference documents `mine`. It does not:
    `GET …/meetings` is not in the public reference, and promising it is the
    owner's decision. The SDK and meetings-worker's docs describe it.
- **Known limits**: *Mine* reads the workspace's meetings by time until it has
  a page, so a member with few of 20,000 makes it read them all (some 7 ms in
  SQLite; not measured on D1). Search looks at up to 660 matching meetings.
- **While it deploys**: the app may be live a little before the two Workers. An
  older meetings-worker ignores `mine`, so the app leaves out others' meetings
  itself; an older pages-worker ignores `only`, so for those minutes the search
  on Meetings also finds ordinary pages the member can open.
- **Reviewed** by a fresh reviewer: no leak on the server. Its findings in the
  app are fixed: a landed trash or rename came back, a new meeting was lost to
  a first answer already on its way, long search results scrolled a phone
  sideways, and the kept list could be dropped.
- **Found on the way**: leaving a page for Home or Meetings replaced the app
  with "Something went wrong" (the top bar's title); fixed ahead of this in #235.
- **Tests**: `tests/meetings-worker/src/list-access.test.ts` (two members, a
  restricted page and a private teamspace, and an agent),
  `tests/pages-worker/src/search.test.ts`,
  `tests/web-console-next/src/all-meetings.test.ts`. The screen was driven in
  Chromium on a production build with a stand-in for the API, wide and at
  375 px, light and dark, by keyboard, with axe on the list.
- **Checked on stage** with two throwaway accounts and made-up meetings, by API
  and in Chromium, wide and at 375 px: Mine and Everyone, the months, search by
  title, filed under a page and not named to a member who cannot open it. A
  list took some 1.1 s where a list of pages takes 0.3 s, whatever was asked.
  Not checked there: offline, search by the text of notes, an agent.

## KG-33 as built (meetings in the sidebar, and filing one)

- **The tree.** `GET …/pages` takes `meetings=filed`: `NOT EXISTS` on
  `kg_meetings.page_id` for the top of the workspace's own section, so a level
  is never short or empty with more behind it. It works on every level: a page
  listed that holds a meeting has `meeting: true`, which the app needs to know
  what can go back to Meetings. Without it the answer is what it was.
- **The sidebar.** The Meetings row opens to the five latest of *Mine* (the
  list of KG-32, one query for both), the meeting being read, and *See all*
  (`components/meetings/sidebar-meetings.tsx`). Rows are the tree's own;
  `SidebarTree` holds what rows share around the whole sidebar, so a meeting
  can be dragged between the two.
- **Made on this device.** `page.create` in the outbox carries `meeting: true`
  (never sent), and a waiting `meeting.create` marks its page again after every
  answer, so the page is not in the tree at any point. A refused meeting loses
  the mark and its page is an ordinary one, among the pages.
- **Filing.** `lib/meetings/filing.ts` and `use-filing.ts`: dragging, *Move to*
  with *Under a page…* for every page, *Move to Meetings*, and a drop on the
  Meetings row. The toast has Undo, and says who can read the page now when
  more people can: from what `GET …/pages/{id}/access` says of the two places,
  whoever they are shared with. That answer has `published` now: a page under
  a published one is on the web too, and the toast says that first. An ordinary
  page that is dragged says something only when more people can read it, or may.
- **A move is stored and sent at once**; only the words wait for the answers, at
  most two seconds, so a second move, a trash or a closed tab cannot overtake
  it. The page's own answer has its `place` in it, which tells an answer from
  before the move from one after. Without the answers the toast says that who
  can read it follows its new place. An agent gets neither `published` nor
  `place`.
- **Under a page the member cannot open** a meeting's row says it is at the top.
  So its row is not believed: Undo is offered only once the server has said
  where it was and the member can open that. Otherwise the toast says "This
  can't be undone here.", the same words whether it is hidden or not known.
- **The list of meetings** asks about the pages above in the call that asks
  about the meetings' own.
- **Departures from design §17**
  - The list of meetings has `page` (parent, teamspace, icon, whether anything
    is inside), which the rows need. Under a page the caller cannot open it
    says the same as at the top, and an agent does not get it.
  - *Under a page…* finds pages the member can change with `can=edit` on
    `GET …/search`: the best 20, no databases or rows. Before anything is typed
    it shows recent pages, which can hold one they only read; the server
    refuses that move and it is taken back.
  - *Move to* now confirms every move, an ordinary page's too.
- **Also here, left from KG-32**: a change that lands during *Load more* no
  longer flickers, leaving a long list while offline trims it, and the first
  meeting *Load more* brings takes the focus on a slow device too.
- **Known limits**: the pages *New note* and quick find know without the network
  no longer hold unfiled meetings from the tree, only the ones in the lists of
  meetings and recents. A server from before this ignores the parameter, so for
  the minutes of a deploy the tree can still show meetings. Offline, a tree
  kept by the version before shows the meetings this device does not know as
  such, until it is asked for again. Offline, moving an unfiled meeting that was
  not made or moved here a moment ago has no Undo, as where it was is not known.
  The server does not say who a page above that the member cannot open is
  shared with, so the toast can miss those people.
- **Reviewed** by a fresh reviewer, who blocked it: the sidebar could overwrite
  the open page's data, and the toast said nothing of people, groups and the
  whole workspace a page is shared with. Both are fixed with tests, as are its
  other findings. The published page was found while fixing the second. The
  second look blocked it again: the move waited for the answers before it was
  stored. That, and what else it found, is fixed as said above. The last look
  cleared it; a page someone else had just moved is now compared with, and put
  back to, where the server says it was, not where this screen last had it.
- **Checked on stage** after #248 (deployed to stage and prod) with throwaway
  accounts and made-up meetings, by API and in Chromium, wide and at 375 px: the
  five latest, an old one being read, filing by dragging, by keyboard and on a
  phone, Undo, out of a restricted page with who can read it now, a member who
  cannot open the page above or a private teamspace, and offline: made, filed,
  and sent when the network was back. Not checked there: an agent, a page
  published on the web, trash and restore, prod signed in.
- **Seen there**: taken out of a page while it is open, a meeting's breadcrumb
  still names that page until the server answers, some two seconds.

## KG-34 as built (record in one press, and word when the notes are ready)

- **Record now** is in Home's box while it is empty (from 768px up), and is the
  round button at the foot of Home and the wide one on Meetings on a phone. It
  is *New meeting* with KG-15's "record as it opens", so the consent notice and
  the workspace's rules still come first. *New meeting* elsewhere records
  nothing by itself, as before.
- There is no address that starts a recording, and so no shortcut of the
  installed app: a link from anywhere could then open the microphone.
- **Notes ready**: a new inbox kind, `notes`, written by meetings-worker in the
  batch that finishes an automatic run, for whoever recorded. Notes asked for
  by hand add none. While the app is open elsewhere it says so at the foot of
  the screen within a minute, with Open; on the meeting's page the item is read
  without a word. No migration: `kind` is text.
- **Not done:** a notification outside the app, and the widget on a phone's
  home screen, which wait for the phone apps. Both native apps, not released,
  show the new kind as they show a reply until then.

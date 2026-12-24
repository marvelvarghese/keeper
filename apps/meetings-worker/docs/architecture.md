# meetings-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/meetings-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `pages-worker`, `membership-worker`, `policy-worker`.
  Every route asks membership-worker for the caller's role facts and
  policy-worker for a decision on a `meeting.*` action.
- **D1** → `PLATFORM_DB`, the platform database.
- **R2** → `AUDIO`, the files bucket pages-worker binds as `FILES` (same
  wiring key, `cloudflare-r2/<env>:files_bucket_name`; no new bucket). Audio
  lives under `meetings/<org uuid>/<meeting uuid>/<seq>.webm|ogg`; pages'
  files live under `files/`.
- **Workers AI** → `AI` (stage, prod), for `@cf/openai/whisper-large-v3-turbo`.
  `MEETINGS_STT_PROVIDER` (var, `workers-ai`) picks the transcriber.
- **Cron trigger** `*/2 * * * *` (stage, prod): the sweeper (`src/sweeper.ts`).
- **Durable Object** → `MEETING_SESSION`, class `MeetingSession`
  (`src/live/session.ts`, exported from `src/index.ts`), SQLite-backed
  (`migrations: [{ tag: "v1", new_sqlite_classes: ["MeetingSession"] }]`,
  stage and prod), one per meeting (KG-6). `MEETINGS_LIVE_PROVIDER` (var,
  `whisper-window`) picks the live provider.
- **Wired configuration** (resolved at deploy time from job-output secrets
  published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`,
  `WIRING_CLOUDFLARE_R2_STAGE`, `WIRING_CLOUDFLARE_R2_PROD`.
- **Test seams** in `Env`: `AUDIO_STORE` (replaces the R2 store),
  `TRANSCRIBER` (replaces the provider) and `LIVE_RUNTIME` (WebSocketPair,
  the 101, the clock and timers of the live session).

## Events (KX-1)

`meeting.created`, `meeting.recording_stopped` and `meeting.notes_ready` go to
`events_event_log`, in the batch of the change they report
(`packages/db/src/meetings/events.ts`), and webhooks-worker sends them on. They
carry ids, a duration and the page's title where the whole workspace may know
it: never transcript text, notes or an attendee. A new write that ends a
recording or finishes a run must append its event the same way.

## The live transcript (KG-6)

`GET …/meetings/{id}/live` with `Upgrade: websocket` (`src/handlers/live.ts`).
api-edge authenticates the token the browser sends as the subprotocol
`bearer.<token>` beside `keeper.v1`, strips it, counts the upgrade once in
`meetings_live`, and relays the socket (closing it with 4401 `token_revoked`
when identity-worker refuses the token on its once-a-minute check). Here:

1. The writer needs `meeting.write` and a meeting `idle` or `recording`
   (`idle` → `recording`, `started_at` set, as a first upload does); a viewer
   (`?role=viewer`) needs `meeting.read`, any state. Anything else is 404, a
   stopped meeting refuses a writer with 409, no `Upgrade` is 426. Agents get
   404 (`src/agent.ts`).
2. The upgrade goes to `MEETING_SESSION.idFromName(<meeting uuid>)` with the
   meeting, role and language in `x-live-*` headers. The object accepts the
   socket with the hibernation API (`state.acceptWebSocket`, tag `writer` or
   `viewer`) and answers the 101 with `keeper.v1` if it was offered. A meeting
   has one writer: a second writer request is attached as a viewer.

**The protocol** (types in `@saas/contracts/meetings-live`):

| Direction | Frame | Meaning |
|---|---|---|
| client → server | binary | PCM16LE mono 16 kHz audio, whole samples, ≤ 64 000 bytes (the app sends 250 ms) — writer only |
| client → server | `{"type":"stop"}` | transcribe the rest, close every socket with `stopped` — writer only |
| client → server | `{"type":"resume","offsetMs"}` | before a reconnected writer's first frame: move the live clock forward to the recording clock |
| server → client | `{"type":"ready","role","clockMs"}` | first message; which role the socket got, where the clock stands |
| server → client | `{"type":"interim","startMs","endMs","text"}` | text that may change (streaming provider only); never stored |
| server → client | `{"type":"segment","seq","startMs","endMs","text","source":"live"}` | a final, stored |
| server → client | `{"type":"error","code"}` | `read_only`, `bad_frame`, `bad_message`, `bad_resume`, `transcription_failed`, `behind`; the socket stays open |
| server → client | `{"type":"closed","reason"}` | then a close frame: `stopped` 4000, `idle` 4001, `max_duration` 4002, `token_revoked` 4401 (from the edge) |

**The clock.** `startMs`/`endMs` are on the meeting's audio clock: 0 at the
first audio, advancing by the samples the writer sends (÷ 16 kHz),
cumulative across sessions (kept in the object's storage). That is the clock
the batch chunks use — a chunk starts at the sum of the durations before it
— so a live segment and a chunk that hold the same speech hold the same
range. A writer that reconnects after a gap sends `resume` with its recording
clock; the live clock moves forward over audio it did not hear.

**`whisper-window`** (default; no vendor, no secret). The object buffers the
samples and cuts a window at the end of the first quiet 100 ms frame (RMS
under 0.01) after 4 s, or at 6 s; a 2 s pause in the frames cuts what is
buffered. Each window is wrapped as WAV (44-byte header) and sent to the
batch transcriber (Workers AI Whisper) with `contentType: audio/wav`; its text
is stored as one final segment and sent to every socket. One window is in
flight at a time; past six waiting, the oldest is dropped (`behind`). A window
with no frame above the threshold is not transcribed. A silent window, or one
Whisper heard nothing in, is stored as a segment with empty text — a
**coverage marker**: `listTranscript` never lists it, but it counts as
covered. A failed window is not stored (`transcription_failed`); its chunk
covers it.

**`workers-ai-stream`** (off). Workers AI Deepgram Flux over the binding's
WebSocket (`ai.run("@cf/deepgram/flux", { encoding: "linear16", sample_rate:
"16000" }, { websocket: true })`, `src/stt/workers-ai-stream.ts`), through the
Transcriber's optional `stream()`. Updates go out as `interim`; `EndOfTurn` is
stored as a final from the turn's start, with a marker over the silence before
it. Typed by the installed workers-types, unverified until deployed; a stream
that fails falls back to whisper-window for the rest of the session. English
only.

**Seqs.** A live segment's seq is `bucket × 1000 + 500 + n` (bucket = start ÷
30 s, n = live segments already started in that bucket, < 500); batch seqs are
`chunk seq × 1000 + index`. A transcript that mixes them lists in time order
to within one chunk; clients that need exact order sort by `startMs`.

**Limits.** A session (first socket to last) closes after 4 h
(`max_duration`) and after 2 min without audio (`idle`); the object's alarm
checks both. Stop (`POST …/stop`) calls the object first (`POST /stop`, up to
10 s): it transcribes the last audio and closes every socket with `stopped`,
then the batch pass runs.

**The batch path fills only the gaps** (`src/transcription.ts`,
`src/live/coverage.ts`). While a meeting has live segments, the upload's
background pass defers; Stop and the sweeper (chunks over a minute old) take
each chunk in order and read the live segments over its range. Covered (the
union of live segments, markers included, ≥ 90 % of the chunk's range): no
batch segments, but its audio is deleted and its seconds metered once, as
any chunk's (`covered`). Under 90 %: transcribed whole, as before.

## Audio and transcription (KG-3)

1. **Upload** `PUT …/audio/{seq}`: the headers are checked first (seq, media
   type, duration, declared length), then `meeting.write`, then the meeting
   and its page. The body is counted as it arrives and refused past 4 MiB.
   The object is written to R2, then one D1 batch upserts the
   `kg_audio_chunks` row (only while the meeting is `idle` or `recording`,
   and never over a chunk already transcribed) and moves `idle` to
   `recording`. If the row is refused, the object is deleted again.
2. **Background pass**: after answering, `ctx.waitUntil` transcribes the chunk
   if every chunk before it has arrived (so its offset is final).
3. **Stop** moves the meeting to `transcribing` and transcribes its pending
   chunks in seq order for up to 20 seconds; when none is left it is `ready`.
4. **The sweeper** (every two minutes) picks up chunks pending for over a
   minute, finishes meetings with nothing left, fails meetings transcribing
   for 30 minutes after Stop, and deletes a failed meeting's audio.

**Transcribing one chunk** (`src/transcription.ts`): read the object, call the
`Transcriber`, shift each segment by the sum of the `duration_ms` of the
meeting's earlier chunks (cumulative durations, not seq × 30 s), number it
`chunk seq × 1000 + index`, then in **one D1 batch**: the segments
(`source = 'batch'`), the usage record and the chunk's `deleted_at` — each
statement guarded on the chunk still being pending, so a chunk transcribed
twice (background pass racing Stop, or the sweeper) is written once. Then the
object is deleted from R2. A chunk whose object is gone is marked deleted with
no segments, so it cannot hold its meeting in `transcribing`.

**Audio is transient** (design decision 3): `KEEP_RECORDINGS_DEFAULT = false`.
"Keep recordings" is a workspace setting in the design; there is no setting
store yet. While it does not exist, `deleted_at` is also the "transcribed"
marker; turning the setting on needs a `transcribed_at` column.

**One-source recordings are the exception** (keeper-transcripts KV-8). Only a
model can tell their speakers apart, and only in one request over the whole
recording. The app says so with `?sources=1`, and those chunks are marked
`final_pass = 'waiting'` at upload and keep their object past transcription. After
Stop the meeting's Durable Object runs `src/final-pass.ts`, before the
automatic notes: the chunks joined into one WebM (`src/audio/webm.ts`), one
Nova-3 request with `diarize`, and its segments in place of the transcript.
However it ends the audio is given up (`over`), deleted, and only then
unmarked. The sweeper retries deletes, asks for a pass that never ran, and
gives audio up 24 hours after Stop, or after the last chunk when nobody
stopped. `MEETINGS_SPEAKER_PASS=off` keeps no audio and runs no pass.

**Metering**: one `metering_usage_records` row per transcribed chunk, metric
`meeting.audio_seconds`, quantity `ceil(duration_ms / 1000)`, resource the
meeting's public id, idempotency key `meeting.audio_seconds:<mtg>:<seq>`
(unique per organization). It is written straight into metering's table in
the transcript batch, the way every worker writes audit events into the
events tables, because the sweeper has no actor to call metering-worker's
`organization.metering.write`-guarded API with. metering-worker's hourly
rollup picks it up like any other record. No quota is enforced yet (design §9
caps are config, later).

## Chunks transcribed on the device (KG-12)

The desktop app can transcribe a chunk itself (whisper.cpp, design §8) and
then sends `PUT …/transcript/device/{chunkSeq}` **instead of** the chunk's
audio (`src/handlers/device-transcript.ts`). The decision: the app does not
upload audio for a chunk the device transcribed — the audio never leaves the
device — so the server needs a way to count a chunk it never received:

- The chunk gets a `kg_audio_chunks` row like any other — its `duration_ms`
  from the body, `r2_key` empty, 0 bytes — written **already transcribed**
  (`deleted_at` set) in one D1 batch with its segments, so it is never
  pending: the batch pass, Stop and the sweeper never see it, the next
  chunks' offsets (sum of the earlier rows' durations) include it, and
  `finishIfTranscribed` moves the meeting to `ready` on Stop as usual. No
  migration: the row's shape is unchanged.
- Segments: `source = 'device'`, seq `chunkSeq × 1000 + index` (KG-3's
  numbering), times shifted by the chunk's offset exactly as the batch pass
  shifts its own — the device sends times relative to the chunk, so the
  server's clock is the only one stored. Live text in the chunk's range gives
  way, as for a batch chunk (KG-7).
- Idempotent per chunk: a chunk already transcribed (sent before, or
  transcribed from an uploaded copy) answers 200 and writes nothing. A device
  transcript of a chunk whose audio was uploaded and is still pending wins:
  the same batch, guarded on the chunk being pending, writes the device
  segments and marks it done; the waiting object is deleted after.
- **Not metered**: no `meeting.audio_seconds` row (design §9); the device did
  the work.
- Order: the offset is read when the chunk arrives, so the app sends a
  recording's chunks one at a time in seq order (its outbox already does).
  A chunk that arrives before an earlier one would be shifted short by that
  one's duration; the batch pass avoids this by deferring, the device route
  relies on the sender.

Enhance reads the transcript whatever its source.

## The model

A meeting is a page plus one `kg_meetings` row (`page_id` unique). The page
holds what people read; the row holds the meeting's state (`idle`,
`recording`, `transcribing`, `ready`, `failed`), its template, language and
times. The transcript and audio chunks are written from KG-3 on; Enhance
runs later.

**Access to a meeting is access to its page.** There is no second access
model: meetings-worker checks its own action, then asks pages-worker, as the
actor, about the page.

- Create: `meeting.write`, then `POST /v1/organizations/{org}/pages` on
  pages-worker with the actor's headers and the request id. pages-worker
  checks `page.create` and the parent, and seeds the document. A refusal from
  pages-worker (4xx) is passed on unchanged.
- Get: `meeting.read`, the row, then `GET …/pages/{pg}` on pages-worker as the
  actor. Anything but 200 answers 404.
- List: `meeting.read` and `page.read` on the workspace, then the rows joined
  to `kp_pages` for the title, live pages only. pages-worker's
  `POST …/readable-pages` then says, as the actor and for many pages in one
  call, which pages they can open (keeper-sharing's effective-access
  function), and the other meetings are dropped. This holds for the plain
  list, a `from`/`to` window, `?pageId=` and `?calendarEvent=`. When
  pages-worker cannot say, the answer is 503, never an empty list.
- The list's cursor (KG-31): a page is filled with meetings the actor can
  open, reading further when some are hidden, and `nextCursor` is the last
  meeting *shown*, given only when another one they can open follows. A short
  page or a cursor therefore never says that hidden meetings exist. At most
  three rounds are looked at (the page, then 3,000 twice, ids only), because
  one request may make 32 Worker calls. When they run out, a page with
  meetings in it still gets a cursor, the last one shown, so nothing older is
  lost; that short page is the one hint left. Behind some 6,000 hidden
  meetings in a row the list ends.
- `mine=1` (KG-32) is a condition in the list's SQL, so it narrows what is
  read before the check above, and the rule for pages and cursors holds. It
  walks the workspace's meetings by time until it has enough: a member with
  few of 20,000 meetings makes it read all 20,000 rows, some 7 ms in SQLite.
  No index serves `recorded_by`; add one if workspaces grow far past that.
- `filedUnder` (KG-32): the page above a meeting's page may be closed to
  someone who can open the meeting. It is asked about with the meetings' own
  pages, in the same `readable-pages` call (in one more only past the first
  hundred), and its title is read only after the answer. Null does not say which of the two
  it was: no page above, or one the actor cannot open.

## Nothing half-made

D1 has no transaction across two Workers. The create writes the page first,
then the row, with an insert guarded on the page being live in the same
organization. If the row cannot be written, the handler trashes the page
(`DELETE …/pages/{pg}` as the actor) before answering, so a failed create
does not leave a page that looks like a meeting and is not one. The trash is
best effort: if that call fails too, an ordinary page is left, which the
member can delete.

A create that attaches an existing page (KG-10, `pageId`) makes no page and
never trashes one: the client made the page (the outbox's `page.create`, just
before), and it holds the member's notes. A refusal leaves it an ordinary
page.

## Reading another context's table

`@saas/db/meetings` reads `kp_pages` (title and trash state) in the same
query as the meeting: the meeting has no title of its own. It never writes
it; every page write goes through pages-worker.

## Ids

`mtg_<32 hex>`, a UUID without dashes. Parsed strictly (lower-case hex,
exactly 32); anything else is 404 without a query.

KG-10: a client may choose a meeting's id on create, as KN-1 lets it choose a
page's: a version 4 UUID (`isClientMeetingId` in `@saas/contracts/meetings`),
so it is as unguessable as the server's and grants nothing. The rules mirror
pages-worker's: the id is read first — an existing meeting of this
organization with the same page is a replay (200), anything else a clash
(409); a unique violation at the insert (the same create sent twice at once,
or an id taken in another organization, which this one learns nothing of) is
read again and answered the same way. A create with an id but no `pageId` is
never a replay (the edge's Idempotency-Key replays it within 24 hours).

## Boundaries

This Worker owns its bounded context: its data, its invariants, its API
surface (exposed through the edge's meetings facade). Cross-context calls go
over service bindings; nothing else may reach into its storage.

## Templates (KG-8)

A template is a name plus Markdown instructions: the sections Enhance writes
after Summary, Decisions and Action items, each a `## ` heading with what goes
under it. The five built-ins are code (`src/templates/builtin.ts`, ids
`builtin:<slug>`): the same in every workspace, changed by a deploy. A
workspace's own are rows in `kg_templates` (ids `tpl_<32 hex>`), soft-deleted
so a past run's `template_id` still names something. The 50-per-workspace
limit is checked inside the insert (`INSERT … SELECT … WHERE (SELECT COUNT(*)
…) < 50`), so two concurrent creates at 49 cannot both land.

`kg_meetings.template_id` and `kg_enhance_runs.template_id` hold the public
id (`builtin:…` or `tpl_…`), not a UUID: the column names either a built-in
in code or a row. Enhance resolves `templateId` from the request, else the
meeting's, else `builtin:general`; anything not a built-in or a live template
of the organization (malformed, deleted, another workspace's) answers 422
`unknown_template` before a run starts. A template named in the request is
written to the meeting, so the next run and the app's picker start from it.

**Action items (KE-4).** After the notes are written, the member's own items
(their first name, or "Me" when they recorded it) go to the Tasks database
pages-worker chooses. Without one, or when that call fails, they go to
`kg_todos` as before. `GET`/`POST …/meetings/{id}/action-items` reads the items
from the page as it is now and adds the ones named. `src/enhance/due.ts` sets a
due day only when the words state one, in English.

**To-dos (KG-27, KE-5).** `GET`/`POST …/todos` and `PATCH`/`DELETE …/todos/{id}`
answer from two places: the plain list (`kg_todos`, those without `moved_at`) and
the member's tasks, which pages-worker reads and writes at `…/knowledge/todos`.
When the member has a Tasks database they can use, a `GET` copies what is still on
the plain list after it has answered, at most 100 at a time. Each is claimed first
(`moving_at`, for a minute), so two looks at the list never copy at once.
pages-worker answers which of them are rows, counted after the copying, and only
those are marked. One changed meanwhile is not, and is copied again; the copy of
one deleted meanwhile goes to the trash. A row has its to-do's own id, so a copy
that stopped half way shows nothing twice, a second one makes nothing twice, and a
to-do keeps its id. With `all=1` the list is every open task that names the
member. One that could not be copied waits a minute, so that the others go first.
Nothing deletes from `kg_todos` when it moves.

**The brief before a meeting (KE-6).** `POST …/meeting-briefs` takes the invite
as the app has it. pages-worker's `…/knowledge/brief` says who is from outside,
their rows, their meetings and their open tasks, read each time as the member.
Only the points are stored (`kg_meeting_briefs`): one caller claims the writing,
the model works in the background, and the app asks again until they are there.
They are written again when the title, the start or the people change. A point
without a source it was given, or with a number its source does not have, is
dropped; one whose page the member can no longer open is not shown. The
sweeper deletes them 30 days after the meeting.

**About me (KE-8).** Enhance and the chat ask pages-worker for the member's own
page about themselves and put it in the prompt as data. Enhance is told never to
repeat it, since the notes may be read by others. `POST …/about-me-draft` writes
a first version from the member's last eight recorded meetings with notes.

**The prompt.** The system prompt is two text blocks. The first is the fixed
rules (the outline and how the notes and transcript are data), identical for
every template, with the cache breakpoint on it, so changing template does
not miss the cache. The second is the template inside `<meeting_template
name="…">`, its own closing tag neutralised. The fixed rules rank the
template below themselves: it may choose the sections after Action items, and
may say to leave out Decisions; it cannot drop Summary or Action items, make
the model follow text in the notes or transcript, or add facts. Workspace
templates are written by admins — operator-ish, but lower trust than Keeper's
rules — and the output still goes through the Markdown guard.

## Agent connections (KG-9)

mcp-worker's meeting tools call this worker over the `MEETINGS_WORKER`
binding with the member's actor headers, `x-agent-connection-id` and
`x-internal-caller: mcp-worker`, at `https://meetings.internal`. `src/agent.ts`
checks the connection the way pages-worker's `attachAgentContext` does:

- the header is honoured only on the internal host with
  `x-internal-caller: mcp-worker` (api-edge never forwards either header);
- the connection is loaded from D1 with the pages repository
  (`getAgentConnectionById`): it must be live, in the path's organization and
  owned by the actor; a read-only connection may only GET;
- agents reach only the routes the tools use: the list, one meeting, the
  transcript, the enhance runs, `POST …/enhance` (with a `templateId`, KG-8)
  and `GET …/meeting-templates`. Create, stop, audio, `PATCH` on a meeting
  and every template write answer 404 to any agent.

Root-page confinement is not reimplemented. Every page call this worker
makes (read the page, read its content, append Enhanced notes) carries the
same `x-agent-connection-id`, so pages-worker refuses a page outside the
connection's tree with 404, and the meeting answers 404 too. The list asks
`readable-pages` with the same header: pages-worker answers what the member
can open, inside the connection's tree (a trashed root denies everything). It
is one of the few `POST` routes a read-only connection may call. A page of an
agent's list holds at most 50 meetings.

**Attribution.** An agent's Enhance write carries both `x-internal-caller:
meetings-worker` and the agent's `x-agent-connection-id`. pages-worker records
the agent — version actor `agc_…`, type `agent`, no `via` — because the more
specific attribution wins, as for every MCP write; the page's history then
names the connection that asked for the notes. The Enhance run's `created_by`
is the same `agc_…`. Authority is unchanged: policy is still asked about the
member, and pages-worker still checks the member's `page.update`.

## The people in the meeting (KW-2)

`POST …/meetings/{id}/participant-link` gives a member who may record a token
for a link (`/r/<token>` in the app); `kw_session_links` keeps its SHA-256.
`GET /v1/public/recordings/{token}` and `POST …/stop` answer api-edge alone
(`x-internal-caller`), with no actor: api-edge limits them by address and by
token and puts the recorder's name in the place of their id.

A stop marks the link and moves the meeting to `transcribing` in one batch,
then tells the `MeetingSession` to halt: its sockets close with 4003
`participant_stopped`, and it takes no writer again. From the batch on, uploads,
device transcripts and the live route answer 409 `recording_stopped`, and the
store refuses live segments (`storeLiveSegments`). `Meeting.participantStopped`
(`PARTICIPANT_STOPPED` in `packages/db/src/meetings/participant-links.ts`) is
what they read.

## What may be recorded (KW-3)

`kw_rules` holds a workspace's rules, one condition and one action each.
`mayRecord` (`src/rules.ts`) answers which applies to a meeting, the strictest,
and `refusedByRule` turns `block` and an unconfirmed `confirm` into 409
`recording_blocked` and `recording_unconfirmed`. Uploads ask before the body is
read, so refused audio is never stored; device transcripts, the live route, and
the `MeetingSession` once a minute (close code 4005) ask too. An answer that
allows is kept a minute per isolate; one that refuses is not kept. A failed
read refuses with 503, which the app retries; a live session goes on through one
and asks again a minute later. "Confirm" holds only until the recording starts,
and a confirmation names the rule's `updated_at` it was read at.

A new way for speech, or a picture, to reach this worker must call
`refusedByRule` as well.

## What was shown (keeper-capture KY-1)

`src/handlers/snapshots.ts` takes a picture of each slide of a shared tab or
window. The app decides what is a slide and never sends a whole screen
(web-console-next `src/lib/meetings/slides.ts`); whether one may be kept is
decided here before its body is read, by what refuses audio, by the workspace's
`snapshots`, and by the hundred a meeting has; and, all but the workspace's
rules, again in the statement that keeps it. The bytes must be a still WebP file (`src/snapshots/webp.ts`
reads its size; the app's word is not taken). They go to pages-worker as the
member's own upload, so a picture is a file of the page, with its access, trash
and purge.

Deleting marks the row (`deleted_at`) first: one by itself, or all of a meeting
in the batch that deletes its transcript, by hand or by retention.
`src/snapshots/files.ts` then has pages-worker delete the files
(`POST /v1/internal/pages/files/delete`, which the edge does not have) and
forgets the rows; what fails, the sweeper tries again. A row is there
before its file, with an id chosen here and `deleted_at` five minutes ahead,
and keeping it clears that: an upload cut off anywhere is cleaned up as well.
Pictures of a meeting nobody stopped expire by their own age.

Who reads the list is who reads the transcript. Where a workspace keeps that to
who recorded, pages-worker also withholds the file and leaves it out of exports
(`withheldSnapshotFiles`), unless the picture is on the page.

**For a model (KY-2).** Enhance is given the 20 slides that were on screen
longest, after the images of the member's own notes, each under its number and
moment, and places one by writing `[[slide 3]]`. `src/enhance/slides.ts` makes
that an image block of the page's own file and drops numbers it did not give.
What the model wrote itself that would load from an address becomes words, and
so does a link whose address is in neither the notes nor the transcript: a
slide can say anything. At most 20 pictures go in one request, the member's
images first; refused, they are left out, the slides before the others. The chat has
`look_at_slides`, as closed as `read_transcript`; its pictures are kept with the
step, so one step holds 1.2 MB of them at most. Both read the bytes from the
bucket itself (`src/snapshots/pictures.ts`), not through pages-worker, and
neither does where the workspace turned slides off.

A slide on the page leaves it when it is deleted (`?notes=1`; 409
`snapshot_in_notes` without it), or with its transcript. pages-worker does it
with the file, in one write (`takePicturesOut`): what is nested under a picture
stays, and until both are done the row does, for the sweeper. Only the meeting's
own page is looked at, and one in the trash stays as it is.

## Numbers hidden (KW-5)

`src/hide-numbers.ts` is a pure function between whoever wrote the speech down
and the store. `SpeechSettings.hideNumbers` (the workspace's choice, or that of
who made or records the meeting) says when. It runs in `transcribeChunk`, the
device transcript's route, the import, the final pass (before it measures), and
the `MeetingSession`. There each final is stored at once, without a number that
may still go on (`hideLive`), and rewritten (`rewriteLiveSegment`, and the same
segment sent again) once what follows tells what it was; the last 45 seconds, or the whole of a number that is being read out,
are kept in memory for that (`recent`), and interims are cleaned too. What it removes is kept nowhere. A new way into
`kg_transcript_segments` must call it too, and store nothing while the setting
cannot be read.

## What a workspace chose (KW-4)

`kg_workspace_prefs` holds a workspace's choices; no row means the defaults.
Whatever sends text to a model asks `aiNotes` or `aiChat` first and answers
403 `turned_off_by_workspace` (`turnedOff` in `src/workspace-choices.ts`; the
day falls back to its template instead). Whatever shows or uses a transcript
asks `mayReadTranscript`: with `transcript_sharing = 'recorder'` it is for who
made or recorded the meeting. The `MeetingSession` asks again once a minute and
closes the sockets it is no longer for (4403). A new route that does either must
ask too.

## The chat (keeper-chat KH-1)

`…/chats` (`src/handlers/chat.ts`) keeps a member's conversations in
`kh_conversations` and `kh_messages`. A question writes itself and a `running`
answer to D1, one at a time per conversation, then hands the run to the
conversation's `Conversation` Durable Object (`src/chat/conversation.ts`).

- **One step, one alarm.** A step is a model turn and up to three tool calls.
  Everything the next step needs is in the object's storage before its alarm is
  set. A step cut off by the platform starts over, three times at most. After
  12 steps the model must answer.
- **Its tools** (`src/chat/tools*.ts`) search and read pages, databases and
  transcripts. Results are bounded, inside `<keeper-data>` tags their text
  cannot close, and numbered (`src/chat/sources.ts`). When the answer ends, its
  `[n]` become sources with a page, a block or a moment; numbers never handed
  out, links, images and addresses are taken out.
- **Access is asked when a tool runs**, by pages-worker, as the member. The run
  stores who the member is and nothing about what they may open.
- **The socket only carries the answer.** It sends the whole answer when it
  opens and what is added after that, and closes (4000) when the answer is
  over. Asking and stopping are ordinary requests.
- **When the run ends** the answer is written to D1 and the object's storage is
  emptied. The sweeper fails answers left `running` for four hours, and deletes
  the conversations of people removed from the workspace.
- **Tokens** count to `meeting.llm_tokens` (`metadata.kind = "chat"`), a stopped
  or failed turn's included.
- **A script** (`script` in the question; refused on prod) stands in for the
  model. Its calls go through the same loop and access checks, and the answer
  carries a trace of what each step called.

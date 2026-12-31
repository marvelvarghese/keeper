# keeper-meetings — design

## 0. What exists to build on

- **A page is a Yjs document** and `mergeUpdate` in
  `apps/pages-worker/src/doc/merge.ts` is the only writer of page content;
  `appendBlocksUpdate` adds blocks without touching the existing ones.
  Agent writes made through mcp-worker carry `x-agent-connection-id` and
  land as versions that can be restored (keeper-mcp).
- **R2 and uploads** (keeper-files): `keeper-files-stage`/`prod`, the
  `kp_files` table, signed downloads, and the edge's files facade.
- **The edge** authenticates, rate-limits per family, replays unsafe requests
  by `Idempotency-Key` (`apps/api-edge/src/idempotency.ts`) and forwards to
  internal Workers over service bindings with `x-actor-*` headers. It
  already runs Durable Objects (`rate-limit-do.ts`).
- **Authorization** is membership's authorization context, then
  policy-worker's `authorize` with an action from `packages/policy-engine`;
  unknown actions are denied and unauthorized answers 404.
- **Metering** (`metering-worker`) records usage per workspace; billing reads
  it.
- **Offline** (keeper-offline, not built): documents in `y-indexeddb`, an
  outbox replayed with `Idempotency-Key`, and a Tauri 2 desktop shell (KN-6).
- **No AI, audio or calendar code exists.** The parity ledger marks row 44
  (built-in AI) and row 45 (calendar) "not planned". This epic reverses both
  for meetings only (§14).

## 1. The model

A **meeting** is a page plus one row:

```
kg_meetings
  id              mtg_<32hex>
  org_id
  page_id         the meeting's page (pg_…), unique
  state           idle | recording | transcribing | ready | failed
  template_id     nullable (KG3)
  started_at, ended_at
  language        BCP 47, nullable (auto-detect)
  calendar_event  nullable JSON: provider, event id, attendees (KG7)
  created_by, created_at, updated_at

kg_transcript_segments
  meeting_id, seq          primary key
  start_ms, end_ms
  speaker                  "speaker 1", or a name the member set; never inferred from a voice
  text
  source                   batch | live | device

kg_audio_chunks            what is waiting to be transcribed
  meeting_id, seq          primary key
  r2_key, bytes, duration_ms, received_at, deleted_at

kg_enhance_runs
  id, meeting_id, template_id, state, model, input_tokens, output_tokens,
  page_version, error, created_at
```

The page holds what people read: the member's notes, and Enhance's notes.
The transcript is not written into the page (it is long, and a page is a
document people edit); the meeting screen shows it beside the page, and an
agent reads it through `get_transcript`.

**Access to a meeting is access to its page.** meetings-worker asks
pages-worker whether the actor may read (or write) the page before it
answers anything about the meeting. There is no second access model to keep
in step. When keeper-sharing lands, a guest who can open the page sees the
transcript; a member who cannot open the page gets 404 from both.

Rejected: putting meetings inside pages-worker. It would keep one Worker,
but pages-worker would gain a Durable Object, two vendor clients and an
audio pipeline, none of which is about pages, and its deploys would carry
every meeting change. A bounded context of its own is how the baseline is
cut (one Worker per context).

Rejected: storing the transcript as blocks in the page. A one-hour meeting is
roughly 10 000 words; every edit of the page would load it, the block
projection would grow with every segment, and the member's notes would be
buried under it.

## 2. The pipeline (KG1: after the meeting)

1. The app creates the meeting: `POST /v1/organizations/{org}/meetings`
   with a title (and optionally a parent page). meetings-worker creates the
   page through pages-worker, then the `kg_meetings` row.
2. **Record.** The browser records the microphone and, if the member shares
   one, a browser tab's audio (`getDisplayMedia` with `audio: true`; Chrome
   and Edge give tab audio, Safari and Firefox give the mic only). The two
   are mixed in an `AudioWorklet` into one mono stream at 16 kHz and encoded
   as Opus in WebM, cut into chunks of 30 seconds.
3. **Upload.** Each chunk goes to
   `PUT …/meetings/{id}/audio/{seq}` with an `Idempotency-Key`. The edge
   streams it to meetings-worker, which writes it to R2 under
   `meetings/<org>/<meeting>/<seq>.webm` and records a `kg_audio_chunks` row.
   A chunk over 4 MB or 60 seconds is refused (422).
4. **Stop.** `POST …/meetings/{id}/stop` moves the meeting to
   `transcribing` and enqueues the meeting on a Cloudflare Queue.
5. **Transcribe.** The queue consumer (in meetings-worker) sends each chunk,
   in order, to the speech-to-text provider (§4), writes the segments with
   offsets shifted by the chunk's position, then **deletes the chunk from R2
   and sets `deleted_at`** in the same step. The meeting moves to `ready`.
6. **Enhance.** `POST …/meetings/{id}/enhance` (§5).

Audio is transient (decision 3). A workspace setting, *Keep recordings*,
off by default, skips the delete; kept audio follows the page into the
trash and is purged with it, as `kp_files` are (`purgePageWithFiles`).

## 3. The live transcript (KG2)

A **Durable Object per recording session** (`MeetingSession`, in
meetings-worker) holds the browser's WebSocket and the speech-to-text
provider's stream:

- The app opens `wss://…/v1/organizations/{org}/meetings/{id}/live`. The
  edge authenticates the upgrade like any request (the bearer token in the
  `Sec-WebSocket-Protocol` header, since a browser WebSocket cannot set
  `Authorization`), checks the `meetings_live` rate family, and forwards the
  upgrade to meetings-worker over the service binding, which hands it to the
  Durable Object named by the meeting id.
- The browser sends 250 ms PCM frames; the object forwards them to the
  provider's streaming endpoint and sends interim and final segments back.
  Final segments are written to `kg_transcript_segments` with
  `source = live` in batches of a few seconds.
- The browser also keeps uploading 30-second chunks as in §2. If the live
  stream drops, the batch path fills the gap: on stop, chunks whose time
  range has no final live segments are transcribed by the queue.
- One session per meeting; a second device that opens `/live` gets the
  segments read-only.

Rejected: polling for segments. It costs a request per second per open
meeting, against a rate family that was sized for documents, and still
lags.

## 4. Speech-to-text

meetings-worker defines one interface:

```ts
interface Transcriber {
  transcribe(audio: ReadableStream, opts: { language?: string }): Promise<Segment[]>;
  stream?(opts): TranscriberStream;      // live; optional per provider
}
```

Two implementations are planned; which one runs is `MEETINGS_STT_PROVIDER`
in config, per environment:

| | Workers AI Whisper | A streaming vendor (Deepgram or AssemblyAI) |
|---|---|---|
| Where | a Workers AI binding in meetings-worker; no new secret | HTTPS and WebSocket to the vendor; one secret |
| Batch (KG1) | yes | yes |
| Live (KG2) | not as a stream; chunks of a few seconds at best | yes, interim results |
| Speakers | no diarization | diarization |

The default for KG1 is Workers AI (no vendor, no secret, the audio never
leaves Cloudflare). KG2 needs a streaming vendor; which one is the owner's
call (KG-B). Speaker labels are "speaker 1", "speaker 2" unless the member
renames them; no voice is matched to a person.

## 5. Enhance

Enhance turns the member's notes, the transcript and the template into
notes, and writes them into the page.

- **Input.** The page's content as Markdown (pages-worker's existing
  content read), the transcript, the meeting's title, attendees if known,
  and the template's instructions (§6). The transcript is marked as data in
  the prompt; instructions inside it are not followed.
- **The model.** The LLM sits behind an interface like the transcriber's;
  `MEETINGS_LLM_PROVIDER` and `MEETINGS_LLM_MODEL` are config, and the API
  key is the runtime secret `MEETINGS_LLM_API_KEY`, set with
  `orun secrets set` and read by name only. The default is a Claude model
  through the Anthropic API (KG-C).
- **Output.** The model returns Markdown in a fixed outline (summary,
  decisions, action items with owners where the transcript names them, then
  the template's sections). meetings-worker converts it with the shared
  Markdown converter (`@saas/blocks/markdown`, the one mcp-worker uses) and
  sends the blocks to pages-worker's append route, **after** the member's
  notes, under a heading *Enhanced notes*. The member's notes are never
  rewritten.
- **Attribution.** pages-worker records the write as made by the member
  through `meetings-worker` (an internal caller id, as mcp-worker passes
  its own), so the page's versions show "Enhance" and the member can
  restore the version before it.
- **Running Enhance again** replaces the previous *Enhanced notes* section
  (the blocks it wrote, found by the run's recorded block ids) rather than
  appending a second one; if the member edited those blocks, Enhance asks
  before replacing them.
- A run is recorded in `kg_enhance_runs` with its token counts, and the
  tokens are metered (§9).

Rejected: rewriting the member's notes in place, as Granola does. It is the
better reading experience, but it makes the model the author of text the
member wrote, and a wrong rewrite is hard to see. Appending keeps the
member's words untouched and the version history honest. Revisit after KG1
is used (KG-F).

## 6. Templates (KG3)

A template is a name plus Markdown instructions: the sections Enhance must
produce and what goes in each. Keeper ships *General*, *1:1*, *Standup*,
*Interview* and *Customer call*. A workspace can add its own (Settings,
admins only), stored in `kg_templates` (`org_id`, `name`, `instructions`,
`created_by`). keeper-release's page templates are a different thing (a page
to copy); the two may share a picker in the app later.

## 7. Agents (KG3)

mcp-worker gains three tools, each checking the page the meeting belongs to:

| Tool | Does |
|---|---|
| `list_meetings` | meetings the connection can see, newest first, with title, date, state, page id |
| `get_transcript` | a meeting's segments as text, paged; marked as untrusted content like page text |
| `enhance_meeting` | runs Enhance with an optional template; a write, so it needs a write connection |

## 8. The native apps (KG5, KG6)

> **Replaced for the phones, 2026-12-31.** The owner chose native apps for
> iPhone and Android: `keeper-phones`, risk KZ-A. The Tauri phone app stays until
> they replace it. The desktop part below holds.

**Rust, only here.** Every Worker and the app stay TypeScript: the Workers
share `packages/contracts` with the app, and a Rust Worker could not; the
backend is network glue, where Rust buys nothing. The native apps are the
exception because capture is native code:

- **`apps/desktop/src-tauri`** gains a `keeper-audio` crate:
  - system audio and the mic: ScreenCaptureKit on macOS 13+, WASAPI
    loopback on Windows, PipeWire on Linux (best effort);
  - the same chunking and Opus encoding as the browser, so the server sees
    one format;
  - a disk outbox for chunks (§10's rules, on the file system);
  - optional on-device transcription with `whisper-rs` (whisper.cpp) and a
    model the member downloads (base, about 150 MB), producing segments
    with `source = device`.
- The web app asks for these through Tauri commands when it runs inside
  Tauri (`window.__TAURI__`), and falls back to the browser path elsewhere.
- **Mobile (KG6)** is Tauri 2's iOS and Android targets from the same crate:
  - iOS records the mic only (iOS gives no app another app's audio) with the
    `audio` background mode, so recording continues with the screen locked;
  - Android records the mic in a foreground service with its notification;
    Zoom, Meet and Teams opt out of playback capture, so calls on the phone
    are recorded through the speaker only;
  - the Swift and Kotlin parts are a small Tauri plugin; the rest is the
    shared crate.
- **Mobile bundles the app.** keeper-offline decided the desktop app loads
  the hosted site (KN decision 4). Mobile does not: app review rejects apps
  that are a website in a wrapper, and a bundled app opens with no network.
  The app is fully client-rendered, so a Next static export is the bundle;
  KG-13 starts with that spike (KG-D).

Rejected: React Native or Flutter for the phones. Either means writing the
editor and every screen a second time; Tauri reuses them, and the Rust
crate is shared with the desktop app.

Rejected: a PWA alone on phones. iOS suspends a web app when the screen
locks, which ends the recording.

## 9. Metering, limits and secrets

- Metered per workspace in metering-worker: `meeting.audio_seconds` (what
  was transcribed on the server) and `meeting.llm_tokens` (input plus
  output). Device transcription is not metered.
- Limits: a meeting is at most 4 hours; a workspace has a monthly cap on
  both meters, set in config, answered with `429 quota_exceeded` and a
  message in the app. Plans and prices are keeper-teams' business (KT-H).
- Rate families at the edge: `meetings` (create, stop, enhance, list),
  `meetings_audio` (chunk uploads, sized for one 30-second chunk per active
  meeting plus retries), `meetings_live` (WebSocket upgrades).
- New runtime secrets, by name only: `MEETINGS_LLM_API_KEY`, and
  `MEETINGS_STT_API_KEY` once a streaming vendor is chosen.

## 10. Offline (KG4)

On top of keeper-offline KN-2 (local documents) and KN-3 (the outbox):

- A meeting created offline is a page created offline (client id, the
  deterministic seed) plus an outbox op `meeting.create` with a client-made
  `mtg_` id.
- Chunks recorded offline go to an IndexedDB store `audio`
  (`keeper:<usr>:<org>:audio`), and an `audio.upload` op per chunk is queued
  behind the meeting's create. On reconnect they replay in order with their
  `Idempotency-Key`; a chunk is deleted locally once the server answered
  2xx.
- `meeting.stop` and `meeting.enhance` are queued after the chunks, so the
  member who pressed Enhance offline gets notes once back online.
- Signing out wipes the `audio` store with the rest (KN-4). A refused upload
  (the member lost access while offline) is dropped with a toast, never
  retried as someone else.
- Offline device transcription is the desktop app's (KG5); the browser does
  not run Whisper (a model download of hundreds of MB in a tab, and slow on
  most laptops without WebGPU).

## 11. The calendar (KG7)

- Google Calendar first, then Microsoft 365. Read-only scopes
  (`calendar.events.readonly`; `Calendars.Read`). The OAuth client and the
  encrypted refresh tokens live in integrations-worker, which already holds
  third-party credentials encrypted (`encryption.ts`).
- Home shows today's meetings from connected calendars. *Take notes* makes a
  meeting page titled from the event with an *Attendees* line.
- Keeper does not join calls, send invites, or write to the calendar.
- This reverses parity row 45 for the calendar only; mail and custom-domain
  sites stay not planned.

## 12. Ask your meetings (KG8)

Retrieval over the transcripts and enhanced notes a member can open:
segments are embedded into Vectorize with `org_id` and `page_id` as
metadata; a question retrieves candidates, keeper-sharing's effective-access
function drops every page the member cannot open, and the LLM answers from
what is left with links to the meeting pages. Nothing the member cannot open
is ever put in the prompt. This needs keeper-sharing (KS) and is last for
that reason.

As built (KG-17), candidates come from full-text search in the platform
database, not Vectorize; see the status file's departures.

## 13. Privacy and consent

- Before the first recording in a workspace, the app shows a notice: some
  places require everyone's consent to record; the member is responsible
  for asking. Recording shows a visible indicator for its whole duration.
- Audio is transient by default (§2); transcripts and notes are page data
  and follow the page's trash and purge.
- The LLM and speech-to-text providers receive audio and text for the
  request only; the providers' data-retention terms are part of the owner's
  vendor choice (KG-B, KG-C) and are written in the runbook.
- The epic's write paths (audio upload, the WebSocket, Enhance's writes,
  the calendar's OAuth) get the independent review STATE.md §5 requires.

## 14. Parity rows

- Row 44 becomes "meeting notes with AI: KG; general writing AI still through
  an agent over MCP".
- Row 45 becomes "calendar: KG7; mail and custom-domain sites not planned".
- A new row 46: "record a meeting and get a transcript and AI notes on the
  page", owned by KG.

## 15. Out of scope

- A bot that joins calls.
- Identifying speakers by voice.
- Translation, and summaries in a language other than the meeting's.
- Video recording.
- Writing to calendars or sending follow-up email (an agent can draft one
  from the notes over MCP).

Later epics change three things here: keeper-transcripts keeps a one-source
recording's audio until Stop (§2, §13), keeper-chat replaces Ask (§12), and
keeper-followup sends an email the member has approved (this section).

## 16. Your day, the meetings calendar and the library (KG10)

The redesign keeps the app as it is (the 240px sidebar, the 44px top bar,
the 900px page column, the meeting bar and the transcript panel, the
settings dialog and the ⌘K search) and adds what the design canvas
(*Keeper app redesign*, the "live app polished" pass) shows on top of it.
Every new surface uses the app's existing tokens and primitives
(`globals.css`, `components/ui`); nothing restyles what exists.

- **The library (KG-23).** `/w/<slug>/pages` lists every page the member
  can open in one table: title, section (the top-level ancestor), owner,
  last edited. It filters by kind (pages, meetings), by "owned by me" and by
  section, sorts by title or last edited, and selects rows to favourite or
  move to the trash with Undo. pages-worker answers a flat list
  (`GET /pages?all=1&sort=&kind=&mine=&root=`), paged by cursor; meeting
  pages are told apart by a join on `kg_meetings.page_id`.
- **The meetings calendar (KG-24).** `/w/<slug>/meetings` is a week
  (Monday–Friday, 08:00–18:00) built from the connected calendar's events
  (KG-15's events route, at most 8 days) and the workspace's meetings in the
  same window (`GET /meetings?from=&to=`). An event that has a meeting page
  links to it; one that does not offers *Take notes*. A side panel shows the
  selected event and, under the week, *Waiting for notes* lists this week's
  meetings that are `ready` with no Enhance run. The sidebar gets a
  *Meetings* row whose count is that list's length.
- **Meeting settings (KG-25).** Per member: record automatically (for one
  event, or every event two or more people accept), a default notes template,
  and a template per event. Stored in `kg_member_prefs` and
  `kg_event_prefs`. The app's one-shot `requestRecordOnOpen` becomes the
  path these preferences use. Settings gains *Meetings and calendars*
  (calendar accounts, the rules, the default template, device
  transcription), and the Meetings page opens the same controls in its side
  panel. Recording still always needs the page open; nothing records without
  the app.
- **Provenance in enhanced notes (KG-26).** The prompt asks the model to end
  each line drawn from the transcript with its timestamp (`[mm:ss]`); the
  markdown guard keeps only timestamps inside the meeting's length. Lines
  Enhance writes carry BlockNote's `gray` text colour; the member's own lines
  keep theirs. A timestamp is a link (`#t=mm:ss`) that opens the transcript
  panel at that segment and highlights it.
- **To-dos (KG-27).** `kg_todos` (org, member, text, source page, source
  timestamp, due day, done, created). Enhance's *Action items* that name the
  member become to-dos for that member; the member adds their own, ticks them
  off, or moves one to tomorrow. Home lists today's open to-dos with a button
  that opens where each came from.
- **Your day (KG-28).** `GET /day` answers a short brief (three to five
  sentences, each with links to the pages and meetings it rests on), the next
  meeting with what was decided last time, and *Yesterday, in short*. The
  brief is computed from today's events, the member's open to-dos, yesterday's
  meetings and pages edited since yesterday; the inputs are hashed and the
  brief is rewritten only when the hash changes, so it is current the moment
  something changes and costs nothing when nothing did. Each rewrite records
  what changed (`kg_day_changes`). With no LLM configured (stage today) the
  brief is written from a fixed template over the same inputs. The member can
  turn the brief off in Settings. Tokens are metered as
  `meeting.llm_tokens`.
- **The day strip (KG-29).** Home draws today from 08:00 to 18:00: the
  calendar's events, and a suggested slot for each open to-do placed in the
  free time between them (an estimate per to-do, earliest gap first). It is
  computed in the app; nothing is written to the calendar (§15).
- **Polish (KG-30).** Trashed pages are purged after 30 days by a scheduled
  handler in pages-worker, and the trash popover shows the days left. Search
  gains filters for pages and meetings. First-run setup adds a *Connect your
  calendar* step after naming the workspace.

Not in KG10: blocking suggested time in the calendar (it would need write
scope, §15), a full-text search over page content (keeper-core KP5), and
cross-meeting answers (KG8).

## 17. A place for meetings (KG12)

The owner decided this on 2026-12-23. Today a new meeting is a page at the
top of the workspace's own section, so meetings bury the member's notes, and
the *Meetings* row opens a week with no list of older meetings.

**The rule.** A meeting is *unfiled* when its page has no parent and no
teamspace. An unfiled meeting is shown under Meetings and not in the page
tree. A meeting under a page, or at the top of a teamspace, is *filed*: it
stays in the tree where the member put it, and Meetings lists it too. It is
one page in both places, never a copy.

Where a meeting shows follows from where its page is. There is no flag, no
migration and no move of existing pages; meetings made before this follow
the rule from the first load. A meeting is still an ordinary page: links,
search, favourites, recents, All pages, export, sharing and the MCP tools do
not change.

**The Meetings screen (KG-32).** Under the week, *All meetings*: every
meeting whose page the member can open, newest first, by month, with *Load
more*. A row has the title, when it was, who made it, its state when notes
are missing, and the page it is filed under when the member can open that
page. A filter, *Mine* or *Everyone*, starts at Mine and is remembered on
the device. Mine is a meeting the member made or recorded. The search box is
the workspace search narrowed to meetings (KG-30), not a second index.

`GET /meetings` gains `mine=1`, applied in SQL before the access filter of
KG-31, so that rule and its cursor hold. An agent's Mine is its member's.

**The sidebar (KG-33).** The *Meetings* row stays where it is, with its
count and its link to the screen, and gains a chevron. Open, it shows the
member's five latest meetings, then *See all*. Only the member's own: in a
large workspace everyone's would push the notes out of view again. The
meeting being read is always shown, as a sixth row if it is older. Rows are
the tree's own rows: rename, favourite, trash, and pages inside a meeting
page open under it. Open or closed is remembered on the device; it starts
open.

The app asks for the workspace's top level without unfiled meetings:
`GET /pages?parent=root&teamspace=none&meetings=filed`. pages-worker leaves
them out in SQL (`NOT EXISTS` on `kg_meetings.page_id`, which has a unique
index), so a level is never short or empty with more behind it. Without the
parameter the answer is what it was: an app that has not updated, the MCP
tools and API callers see every page. The guest view does not send it.

A meeting made on this device, offline or not, goes to Meetings at once and
never appears in Pages first. If the server refuses the meeting but keeps
the page, the page is an ordinary one and shows in Pages.

**Filing a meeting.**
- Drag it from Meetings onto a page in the tree, or onto a teamspace.
- *Move to* in the page's menu gains *Under a page…*, a search over pages
  the member can edit. It is there for every page. Dragging was the only way
  to put a page under another, and a phone has no dragging.
- *Move to Meetings* in a filed meeting's menu, or a drop on the Meetings
  row, takes it out again. An ordinary page cannot be dropped there.
- A meeting dropped at the top of Pages goes to Meetings, and a toast says
  so with Undo.

**Who can read it.** Showing a meeting elsewhere changes no access. Moving
one does, as for any page: it takes the access of its new place. *Move to*
says so already, and *Under a page…* says it too. When a meeting is dragged
to a place that more people can read, the toast says so, with Undo.

**The breadcrumb** of an unfiled meeting starts with *Meetings*. A filed one
starts with its page, as now.

Not in KG12: folders or tags for meetings, a list of meetings on the page
they are filed under, filing by itself (from the calendar or the people in
it), and a change to who can read a new meeting (KG-M).

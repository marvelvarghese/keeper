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
- **Wired configuration** (resolved at deploy time from job-output secrets
  published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`,
  `WIRING_CLOUDFLARE_R2_STAGE`, `WIRING_CLOUDFLARE_R2_PROD`.
- **Test seams** in `Env`: `AUDIO_STORE` (replaces the R2 store) and
  `TRANSCRIBER` (replaces the provider).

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

**Metering**: one `metering_usage_records` row per transcribed chunk, metric
`meeting.audio_seconds`, quantity `ceil(duration_ms / 1000)`, resource the
meeting's public id, idempotency key `meeting.audio_seconds:<mtg>:<seq>`
(unique per organization). It is written straight into metering's table in
the transcript batch, the way every worker writes audit events into the
events tables, because the sweeper has no actor to call metering-worker's
`organization.metering.write`-guarded API with. metering-worker's hourly
rollup picks it up like any other record. No quota is enforced yet (design §9
caps are config, later).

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
  to `kp_pages` for the title, live pages only. Page access is
  workspace-wide today, so that is exactly the set of meeting pages the actor
  can open. When per-page sharing lands (keeper-sharing) the list must filter
  through its effective-access function.

## Nothing half-made

D1 has no transaction across two Workers. The create writes the page first,
then the row, with an insert guarded on the page being live in the same
organization. If the row cannot be written, the handler trashes the page
(`DELETE …/pages/{pg}` as the actor) before answering, so a failed create
does not leave a page that looks like a meeting and is not one. The trash is
best effort: if that call fails too, an ordinary page is left, which the
member can delete.

## Reading another context's table

`@saas/db/meetings` reads `kp_pages` (title and trash state) in the same
query as the meeting: the meeting has no title of its own. It never writes
it; every page write goes through pages-worker.

## Ids

`mtg_<32 hex>`, a UUID without dashes. Parsed strictly (lower-case hex,
exactly 32); anything else is 404 without a query.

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
connection's tree with 404, and the meeting answers 404 too. The list reads
no page per meeting, so for a confined connection it filters each listed page
of meetings with the pages repository's `isPageInSubtree` (the statement
pages-worker confines with; a trashed root denies everything). An agent's
list is capped at 50 meetings, so a page costs at most 50 subtree checks; it
may hold fewer than `limit` meetings, and the cursor still advances.

**Attribution.** An agent's Enhance write carries both `x-internal-caller:
meetings-worker` and the agent's `x-agent-connection-id`. pages-worker records
the agent — version actor `agc_…`, type `agent`, no `via` — because the more
specific attribution wins, as for every MCP write; the page's history then
names the connection that asked for the notes. The Enhance run's `created_by`
is the same `agc_…`. Authority is unchanged: policy is still asked about the
member, and pages-worker still checks the member's `page.update`.

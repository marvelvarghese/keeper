# meetings-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane. Its tables come from
migrations `230_meetings_core`, `250_meetings_enhance_blocks` and
`260_meetings_templates` (KG-8), applied by `db-migrate` on the same merge.
Until that has run, every data route answers 503.

`api-edge` binds to it (`MEETINGS_WORKER`). On the merge that adds it,
policy-worker's pre-deploy (`tooling/deploy/fleet-stubs.mjs`) places a
placeholder `keeper-meetings-worker-<env>` before the edge deploys; this
worker's own deploy replaces it.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. A migration is never reverted: the tables stay.

## Verify

The worker has no public URL. `GET /health` over a service binding reports
whether its four bindings are configured. Its behaviour is covered by
`tests/meetings-worker`, which CI runs (profile `verify`).

```bash
pnpm --filter @saas/meetings-worker wire:fixture
pnpm --filter @saas/meetings-worker build       # wrangler dry-run
pnpm --filter @saas/meetings-worker-tests test
```

On stage, through the edge: `POST /v1/organizations/{org}/meetings` with a
session token answers 201 with `meeting.pageId`, and the page shows in the
sidebar. Then `PUT …/meetings/{id}/audio/0` with a short WebM recording
(`content-type: audio/webm`, `x-audio-duration-ms`), `POST …/stop`, and
`GET …/transcript` should hold its words; `wrangler deploy --dry-run --env
stage` lists the `AI`, `AUDIO` and `PLATFORM_DB` bindings.

## Common failures

- **503 from every data route right after the first deploy**: migration
  `230_meetings_core` has not been applied yet — check the `db-migrate` lane.
- **503 `Service unavailable` on create**: pages-worker failed or could not be
  reached; nothing was written.
- **404 on a meeting that exists**: the actor cannot open its page (it was
  trashed and purged, or access changed). Through an agent connection (KG-9)
  also: the request did not come from mcp-worker on `meetings.internal`, the
  connection is revoked, another member's or another workspace's, read-only
  and the call is not a GET, the route is not one the MCP tools use (create,
  stop, audio), or the meeting's page is outside the connection's root tree.
- **409 `conflict` on create**: the new page was trashed between its creation
  and the row insert; the page was sent to the trash again. Send again.
  With a client `id`/`pageId` (KG-10, a meeting made offline): the id is
  another meeting's, the page holds another meeting, or the page is in the
  trash. The app drops the meeting's queued ops with one toast and the page
  stays an ordinary page.
- **Service-binding target missing (Cloudflare 10143)**: the target Worker
  does not exist yet on this account — converge the fleet first.

## Audio and transcription (KG-3)

- **What runs where**: uploads transcribe in the background; Stop transcribes
  for up to 20 s; the cron `*/2 * * * *` sweeper does the rest. Its log line
  is `{"msg":"meetings.sweep", transcribed, deferred, failed, ready,
  failedMeetings, purged}`, written only when it did something. Per-chunk
  problems log `meetings.stt.failed`, `meetings.audio.missing`,
  `meetings.audio.read_failed`, `meetings.audio.delete_failed` with the
  meeting id and seq — never audio or text.
- **A meeting stuck in `transcribing`**: the transcriber is failing (look for
  `meetings.stt.failed`), the `AI` binding is missing, or
  `MEETINGS_STT_PROVIDER` names a provider this build does not know (then
  nothing transcribes and nothing is logged per chunk). After 30 minutes the
  sweeper marks it `failed` and deletes its audio. Stop on a `transcribing`
  meeting retries at once.
- **Me and Them (KV-2)**: a recording of the microphone and a call sends
  which source was loud when: `?activity=m0-1200,c1300-2500` with a chunk,
  kept as the R2 object's metadata and gone with it, and `{"type":"source"}`
  messages on the live socket. The rules and thresholds are in
  `packages/contracts/src/meetings-activity.ts` (the desktop app has them
  again in `keeper-audio/src/activity.rs`; a Rust test compares the numbers).
  A transcript with no speakers was recorded from one source, by an older app,
  or in a browser without AudioWorklet.
- **Whisper and WebM/Opus**: the browser records Opus in WebM. Cloudflare's
  model page for `@cf/openai/whisper-large-v3-turbo` documents the input as
  base64 audio but not which containers or codecs it decodes; that WebM/Opus
  is accepted is **unverified** until the first stage recording. If Whisper
  rejects it, every chunk logs `meetings.stt.failed` and meetings fail after
  30 minutes. The fix is on the recording side (encode a format the model
  documents) or another provider behind `MEETINGS_STT_PROVIDER` — this
  worker has no decoder.
- **Speakers of a one-source recording (KV-8)**: `MEETINGS_SPEAKER_PASS` is
  `nova-3` in stage and prod, about $0.31 an hour of such recordings; `off`
  stops it at the next deploy, and the next sweep deletes what was kept. Each run
  logs `meetings.final_pass` with its `outcome` (`separated`, `kept`,
  `failed`) and a `reason`. Audio still kept: `SELECT meeting_id, final_pass,
  COUNT(*) FROM kg_audio_chunks WHERE final_pass IS NOT NULL GROUP BY 1, 2`;
  nothing there should be older than 24 hours after its meeting ended.
- **Names from Google Meet (KV-9)**: `MEETINGS_NAMES=meet` takes them, `off`
  drops what is sent or still held; a recording under way asks the extension
  until it ends. `meet` on stage; `off` on prod
  until they have been seen right in a real call (web-clipper runbook). They
  are held in `kg_spoken_names` until the transcript is finished, two days at
  most.
- **Nova-3 (KV-1)**: `MEETINGS_STT_PROVIDER=nova-3` transcribes chunks with
  `@cf/deepgram/nova-3` over the same `AI` binding, at about ten times
  Whisper's price; the live windows go the same way. Whisper is the default. What Nova accepts is recorded in
  `specs/epics/keeper-transcripts/IMPLEMENTATION-STATUS.md`.
- **Cron limit**: the account was once at the free plan's 5-cron-trigger
  limit (baseline-map §8). It is on Workers Paid now; if a deploy is refused
  over triggers, that is the cause.
- **Audio left in R2**: a failed R2 delete after a chunk's segments are
  stored logs `meetings.audio.delete_failed` and leaves an object under
  `meetings/` that no pending row points at. Delete it by key; nothing reads
  it.
- **Stale-chunk scans**: the sweeper's query reads `kg_audio_chunks` joined
  to `kg_meetings` by state; if it gets slow, index pending chunks by
  `received_at` (a new migration).
- **A meeting left `recording`** (the app closed without Stop) stays so;
  its chunks are still transcribed by the sweeper once in order. Nothing
  stops it automatically yet.
- **Device transcripts (KG-12)**: a chunk sent with
  `PUT …/transcript/device/{seq}` has a `kg_audio_chunks` row with an empty
  `r2_key`, 0 bytes and `deleted_at` set, and segments with
  `source = 'device'`; there is nothing in R2 and nothing metered for it.
  `SELECT seq, bytes, r2_key = '' AS device FROM kg_audio_chunks WHERE
  meeting_id = ?` shows which chunks of a meeting came from the device. A
  409 means the meeting had already stopped taking chunks (the app sent it
  after Stop): the app's outbox drops the later chunks of that meeting.

## The live transcript (KG-6)

- **First deploy creates the Durable Object class.** The template's
  `migrations: [{ tag: "v1", new_sqlite_classes: ["MeetingSession"] }]`
  (stage, prod) does it; `wrangler deploy --dry-run` lists the
  `MEETING_SESSION` binding but not the migration. A deploy refused over the
  migration (a token without Durable Objects permission) is the cause if the
  lane fails here; api-edge's `RateLimiterDO` deploys the same way. Never edit
  or remove the `v1` tag; a later class change is a new tag.
- **Verify on stage after the deploy.** With a session token, open
  `wss://<edge>/v1/organizations/<org>/meetings/<mtg>/live` offering the
  subprotocols `keeper.v1` and `bearer.<token>` (e.g. `websocat
  --protocol 'keeper.v1, bearer.<token>'`): the first message is
  `{"type":"ready","role":"writer","clockMs":0}` and the meeting is
  `recording`. Send 16 kHz PCM16LE (`ffmpeg -i speech.wav -f s16le -ac 1 -ar
  16000 -`, in ~8000-byte frames, real time); `segment` messages follow a
  few seconds behind, and `GET …/transcript` lists them with
  `source: "live"`. A second socket with `?role=viewer` gets the same
  segments. Then `POST …/stop`: both sockets get `{"type":"closed",
  "reason":"stopped"}`, and uploaded chunks the live segments covered get no
  batch segments.
- **Switching on Flux** (`workers-ai-stream`): set `MEETINGS_LIVE_PROVIDER`
  to `workers-ai-stream` in the template's stage `vars`, deploy, repeat the
  check above in English and look for `interim` messages. If the stream
  fails, the object logs `meetings.live.stream_failed`, sends
  `transcription_failed` and goes on with whisper-window, so a wrong guess
  degrades rather than breaks. Flux is billed as Workers AI; no key, no
  vendor account. **Tried on stage 2026-12-15 (#49–#51) and switched off:**
  interims arrived ~1.8 s after speech, but every stream ended within ~5 s
  with `UNPARSABLE_CLIENT_MESSAGE … unknown variant KeepAlive` (the error's
  `detail` carries it). Keeper sends no KeepAlive; the Workers AI WebSocket
  wrapper appears to. Re-test when Cloudflare changes the Flux binding; the
  session replays a dying stream's unfinalised audio into the windows, so a
  failed try loses nothing.
- **Logs** (ids only, never audio or text): `meetings.live.stt_failed` (a
  window Whisper refused; its chunk covers it), `meetings.live.stream_failed`,
  `meetings.live.store_failed` (D1 refused a segment).
- **Live text and batch text both in a transcript**: expected where the live
  stream dropped, fell `behind`, or a window failed — those chunks were
  covered under 90 % and were transcribed whole, overlap included. Covered
  chunks are metered as `meeting.audio_seconds` like any other; the live
  windows are not metered separately.
- **A socket closed with 4401 `token_revoked`**: the edge's once-a-minute
  check got 401/403 from identity-worker. An identity outage does not close
  sockets.

## Enhance (KG-4)

- **The key**: `MEETINGS_LLM_API_KEY`, a runtime secret the owner provides —
  nothing generates it. Set it per environment with
  `orun secrets set MEETINGS_LLM_API_KEY --org <workspace> --env <env>` (an
  Anthropic API key); the next deploy's secrets step pushes it to the Worker
  (`optionalSecretEnv` + `runtimeSecrets` in `component.yaml`). Inspect it by
  name only. Without it the worker still deploys and Enhance answers 503
  `llm_not_configured`; nothing else is affected.
- **Provider and model**: vars in `wrangler.template.jsonc` —
  `MEETINGS_LLM_PROVIDER` (`anthropic`; `fake` writes canned notes and is
  refused in stage and prod) and `MEETINGS_LLM_MODEL` (`claude-opus-5-5`).
  Changing the model is a template edit and a deploy.
- **The request**: one streamed call per run (`max_tokens` 16000, effort
  `medium`, no sampling parameters, thinking left to the model's default),
  the instructions as a cached system prompt and the meeting as the user
  message, with the member's notes and the transcript inside
  `<member_notes>` / `<transcript>` tags as data.
- **Refusal fallback**: the request opts into the API's server-side fallback
  (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`): if the
  model declines, the API retries the same request on a fallback model
  within the same call. The run's `model` is the model that answered.
- **Refusals and cut-offs**: a final `stop_reason` of `refusal` fails the
  run with `error = refusal` (or `refusal:<category>`); `max_tokens` fails it
  with `output_too_long`. Both answer 502 `enhance_failed`, write nothing to
  the page and are not metered (the provider still bills their tokens; the
  run records them). Other run errors: `rate_limited`, `auth_failed` (a bad
  or revoked key — set it again), `provider_error`, `empty_output`,
  `output_invalid` (Markdown past the guard's 200-block/depth-20 limits),
  `page_write_failed`. `GET …/enhance-runs` lists them; the worker logs
  `meetings.enhance.failed` with the meeting and run ids only.
- **A run stuck `running`** (the worker died mid-call) blocks the meeting's
  next run with 409 `enhance_in_progress` for 10 minutes; the next call after
  that marks it `failed` with `abandoned` and goes ahead.
- **Undoing an Enhance**: pages-worker keeps the page as it was before the
  write as its own version, and the write's version names `meetings-worker`
  in `kp_page_versions.via`. There is no restore route yet: until one ships,
  the member deletes the section, or an operator restores from that version.
- **Metering**: `meeting.llm_tokens` (input, cache reads and writes included,
  plus output) per successful run, idempotency key
  `meeting.llm_tokens:<run id>`, in the same batch that marks the run
  `succeeded`.

## Ask your meetings (KG-17)

- **Needs the same key as Enhance**, `MEETINGS_LLM_API_KEY`; without it
  `POST …/meeting-questions` answers 503 `llm_not_configured`.
- **The index**: `kg_search_docs` and `kg_search_fts`, migration
  `480_meetings_search`. The sweeper indexes 20 meetings a run, so older
  meetings appear over the first runs after the deploy; until then they are
  found by their notes. To rebuild, delete the rows of both tables: the sweeper
  fills them again.
- **`meetings.index.failed`**: that meeting's transcript could not be indexed
  and is skipped until it changes (delete its `kg_search_docs` row to retry);
  `*` means the indexing step itself failed and runs again in two minutes.
- **"It did not find my meeting"**: the member cannot open the page, the page is
  in the trash, the meeting is not finished (its transcript is indexed once it
  is `ready` or `failed`), or it uses other words than the question.
- **"ask_failed"** (502): the model refused, failed or was cut off;
  `details.reason` and the `meetings.ask.failed` log line carry the code. The
  question and the meetings are never logged.

## Templates (KG-8)

- **The table**: `kg_templates`, migration `260_meetings_templates`, applied
  by `db-migrate` on the merge. Until it has run, `GET …/meeting-templates`
  and every Enhance answer 503 (Enhance reads a workspace template only when
  one is named, but the list always reads the table).
- **Who may change them**: owners and admins (`meeting.template.manage`,
  policy-worker). Anyone else, and any agent connection, gets 404 on a write.
  The list needs `meeting.read`.
- **Built-ins** live in `src/templates/builtin.ts`: changing one is a code
  change and a deploy; past runs keep the id they recorded.
- **"unknown_template" on Enhance**: the template asked for, or the one the
  meeting remembers, is not a built-in or a live template of the workspace —
  usually it was deleted. The app picks General for such a meeting; an API
  caller passes another `templateId`, or `PATCH …/meetings/{id}`
  `{ "templateId": null }` resets the meeting to General.
- **"template_limit_reached"**: the workspace has 50 live templates; delete
  one (deleted rows do not count).
- **Verify on stage**: as an owner, `POST …/meeting-templates`
  `{ "name": "Retro", "instructions": "## Went well\n…" }` answers 201 with a
  `tpl_…` id; `GET …/meeting-templates` lists the five built-ins then it; a
  builder's POST answers 404; `POST …/meetings/{id}/enhance`
  `{ "templateId": "tpl_…" }` writes notes whose headings end with the
  template's sections, and the run's `templateId` says which.

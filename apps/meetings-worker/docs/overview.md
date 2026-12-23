# meetings-worker

Cloudflare Worker for meetings — a meeting is a page plus a kg_meetings row; access to a meeting is access to its page

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable (`workers_dev: false`): `api-edge` reaches it over the `MEETINGS_WORKER` service binding and forwards the public paths (`/v1/organizations/{org}/meetings…` and, from KG-8, `…/meeting-templates…`) unchanged, with the `x-actor-*` headers. `client.meetings` in `@saas/sdk` is the typed client.

KG-2 made the vocabulary: meetings are created, read and listed. KG-3 adds the recording: audio chunks are uploaded to R2, transcribed with Workers AI Whisper, and deleted as soon as their segments are stored. Enhance comes later (`specs/epics/keeper-meetings/design.md`).

## What it owns

The bounded context `meetings`: the tables `kg_meetings`, `kg_transcript_segments`, `kg_audio_chunks` and `kg_enhance_runs` (migration `230_meetings_core`) and `kg_templates` (KG-8, migration `260_meetings_templates`), reached through `@saas/db/meetings`. The five built-in templates (General, 1:1, Standup, Interview, Customer call) live in code, `src/templates/builtin.ts`. Wire types are in `@saas/contracts/meetings`. `kg_enhance_runs` is not written yet. It also writes one row per transcribed chunk to metering's `metering_usage_records` (`meeting.audio_seconds`), and audio objects under `meetings/` in the files bucket.

## Routes

All under `/v1/organizations/{org}`, in the `{ data, meta }` envelope.

| Method and path | What it does | Policy action |
|---|---|---|
| `POST /meetings` | Create the meeting's page through pages-worker (`title?`, default `Meeting <date>`; `parentId?`), then its row in state `idle`; 201 `{ meeting }`. KG-10: `id?` (a client-chosen v4 `mtg_<32 hex>`, else 422) and `pageId?` (needs `id`; no `title`/`parentId`): attach the meeting to that existing page instead of making one — the page must be one the actor may read (pages-worker, else 404) and live (else 409), and hold no other meeting (409). The same `id` and `pageId` again: 200 with the meeting (a replay, also when two arrive at once); the id with another page, without a `pageId`, or taken in another workspace: 409 with no details. The client's page is never trashed on a failure | `meeting.write` (and pages-worker's `page.create`); with `pageId`, `meeting.write` and `page.update` |
| `GET /meetings?cursor&limit&mine` | Meetings newest first, leaving out those whose page is in the trash or, since KT-2, the caller cannot open (for an agent, its member; 503 when pages-worker cannot say). KG-31: a page is filled past those, and `nextCursor` is given only when another meeting they can open follows (or thousands were looked at: architecture.md). KG-32: `mine=1` lists only those the caller made or recorded (for an agent, its member), and each meeting has `filedUnder`, the page it is under, or null when there is none or the caller cannot open it; `{ meetings, nextCursor }` | `meeting.read` and `page.read` |
| `GET /meetings/{mtg_id}` | One meeting, after pages-worker confirms the actor can open its page | `meeting.read` (and pages-worker's `page.read`) |
| `PUT /meetings/{mtg_id}/audio/{seq}` | Store one chunk (`audio/webm` or `audio/ogg`, at most 4 MiB, `x-audio-duration-ms` 1..60000, seq 0..99999) while the meeting is `idle` or `recording`; the first moves it to `recording`. Transcribed in the background once every chunk before it has arrived. 201 new, 200 replaced or already transcribed; 415, 422, 409 | `meeting.write` (and pages-worker's `page.read`) |
| `POST /meetings/{mtg_id}/stop` | `transcribing` with `ended_at`; transcribes pending chunks for up to 20 s, then `ready` if none is left; 202 `{ meeting }` | `meeting.write` (and `page.read`) |
| `GET /meetings/{mtg_id}/transcript?cursor&limit` | Segments in order (500 by default, at most 2000); `{ segments, nextCursor }` | `meeting.read` (and `page.read`) |
| `PUT /meetings/{mtg_id}/transcript/device/{chunkSeq}` | KG-12: a chunk transcribed on the device (the desktop app's whisper.cpp), sent instead of its audio. Body `{ durationMs, segments: [{ startMs, endMs, text }] }` (times relative to the chunk, at most 1000 segments, text ≤ 2000 chars, body ≤ 256 KiB). Stores the segments with `source = device` (seq `chunkSeq × 1000 + i`, shifted by the durations of the chunks before), and records the chunk as received and transcribed with no audio (`r2_key` empty, 0 bytes) so later offsets and `ready` on Stop work. Not metered. 201 stored; 200 already transcribed (a retry, or transcribed from its audio); a waiting upload of the same chunk is superseded (its audio deleted). 422, 409 (the meeting no longer takes chunks). Agents: no | `meeting.write` (and `page.read`) |
| `POST /meetings/{mtg_id}/snapshots?atMs&hash` | KY-1: keep a picture of what a shared tab or window shows, sent as `image/webp` (still, at most 1 MiB and 1920 pixels a side), as a file of the meeting's page. 201 `{ snapshot }`; 415, 413, 422; 409 when the meeting takes no recording, or has 100 (`snapshot_limit_reached`); 403 `turned_off_by_workspace`. Agents: no | `meeting.write` (and edit on the page) |
| `GET /meetings/{mtg_id}/snapshots`, `DELETE …/snapshots/{snp_id}` | KY-1: the pictures by the moment they were shown, for who reads the transcript; one deleted for good, with its file; 409 `snapshot_in_notes` when the page shows it, unless `?notes=1` (KY-2). Agents: no | `meeting.read`, `meeting.write` (and the page) |
| `POST /meetings/{mtg_id}/enhance` | Enhance (KG-4): body `{ confirm?, templateId? }` (KG-8: the template, which becomes the meeting's default; else the meeting's, else General; unknown or deleted → 422 `unknown_template`); on a `ready` or `idle` meeting, asks the notes model for notes from the page's notes and the transcript, and appends them under a heading "Enhanced notes" through pages-worker (as the member, attributed to meetings-worker). A re-run replaces the last run's blocks; if those were edited, 409 `enhanced_notes_edited` unless `confirm: true`. 200 `{ run, meeting }`; 409 (state, `enhance_in_progress`), 422 `nothing_to_enhance`, 502 `enhance_failed`, 503 `llm_not_configured` | `meeting.enhance` (and pages-worker's `page.read`, `page.write`) |
| `GET /meetings/{mtg_id}/enhance-runs` | The meeting's last 20 Enhance runs, newest first; `{ runs }` (each with its `templateId`) | `meeting.read` (and `page.read`) |
| `PATCH /meetings/{mtg_id}` | KG-8: `{ templateId }` (`builtin:<slug>`, `tpl_…`, or null for General) — the meeting's default template; 200 `{ meeting }`, 422 `unknown_template` | `meeting.write` and `page.update` (and `page.read`) |
| `GET /meeting-templates` | KG-8: the five built-ins, then the workspace's templates oldest first; `{ templates }` | `meeting.read` |
| `POST /meeting-templates` | KG-8: `{ name, instructions }` (1–80 and 1–8000 characters, trimmed); 201 `{ template }`; 422 `template_limit_reached` past 50 | `meeting.template.manage` (owner, admin) |
| `PATCH /meeting-templates/{tpl_id}` | KG-8: `{ name?, instructions? }`; 200 `{ template }` | `meeting.template.manage` |
| `DELETE /meeting-templates/{tpl_id}` | KG-8: soft delete; 200 `{ id, deleted: true }` | `meeting.template.manage` |
| `POST /meetings/{mtg_id}/enhance` | Enhance (KG-4): body `{ confirm? }`; on a `ready` or `idle` meeting, asks the notes model for notes from the page's notes and the transcript, and appends them under a heading "Enhanced notes" through pages-worker (as the member, attributed to meetings-worker). A re-run replaces the last run's blocks; if those were edited, 409 `enhanced_notes_edited` unless `confirm: true`. 200 `{ run, meeting }`; 409 (state, `enhance_in_progress`), 422 `nothing_to_enhance`, 502 `enhance_failed`, 503 `llm_not_configured` | `meeting.enhance` (and pages-worker's `page.read`, `page.write`) |
| `GET /meetings/{mtg_id}/enhance-runs` | The meeting's last 20 Enhance runs, newest first; `{ runs }` | `meeting.read` (and `page.read`) |
| `POST /meeting-questions` | KG-17: `{ question, day? }` (1–500 characters); `{ answer, sources }`, answered from at most 8 meetings whose pages pages-worker lets the member open. 503 `llm_not_configured`, 502 `ask_failed`; 404 through an agent connection | `meeting.read` and `page.read` (and pages-worker's `page.read` on each page) |
| `GET /meetings/{mtg_id}/live[?role=viewer]` | The live transcript (KG-6): a WebSocket upgrade handed to the meeting's `MeetingSession` Durable Object. The writer sends 16 kHz PCM16LE and gets final segments (stored with `source = live`); a viewer only receives. An `idle` meeting moves to `recording`. 101; 426 without `Upgrade`, 409 a stopped meeting (writer), 422 an unknown role. Protocol in architecture.md | writer `meeting.write`, viewer `meeting.read` (and `page.read`) |
| `GET /health` | Whether the four bindings are configured | none |
| cron `*/2 * * * *` (stage, prod) | The sweeper: transcribes what is left, finishes and fails meetings, deletes a failed meeting's audio; keeps the transcript search up to date (KG-17); deletes the files of deleted snapshots (KY-1) | none |

A meeting that does not exist, one the actor may not see, a malformed id and an unknown organization all answer 404 `not_found`, as pages-worker answers for a page. A request made through an agent connection (`x-agent-connection-id`) is accepted only from mcp-worker (KG-9; see architecture.md, "Agent connections"); anything wrong with the connection answers 404. A missing binding answers 503.

## Depends on

- **pages-worker** — creates, reads and trashes the meeting's page as the actor
- **membership-worker** — the caller's role facts
- **policy-worker** — decisions on `meeting.*` and `page.read`
- **db-migrate** — applies `230_meetings_core`, `250_meetings_enhance_blocks`, `260_meetings_templates` and `480_meetings_search`
- **cloudflare-d1** — the platform database
- **cloudflare-r2** — the files bucket (binding `AUDIO`); audio lives under `meetings/`
- **Workers AI** — binding `AI`, model `@cf/openai/whisper-large-v3-turbo` (and, off by default, `@cf/deepgram/flux` for `MEETINGS_LIVE_PROVIDER=workers-ai-stream`)
- **Durable Objects** — `MEETING_SESSION`, its own class `MeetingSession` (KG-6)

## Depended on by

- **api-edge** — the meetings facade (`src/meetings-facade.ts`)

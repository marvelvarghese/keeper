# meetings-worker

Cloudflare Worker for meetings — a meeting is a page plus a kg_meetings row; access to a meeting is access to its page

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable (`workers_dev: false`): `api-edge` reaches it over the `MEETINGS_WORKER` service binding and forwards the public paths (`/v1/organizations/{org}/meetings…`) unchanged, with the `x-actor-*` headers. `client.meetings` in `@saas/sdk` is the typed client.

KG-2 is the vocabulary only: meetings are created, read and listed. Audio, transcription and Enhance come in KG-3 and KG-4 (`specs/epics/keeper-meetings/design.md`).

## What it owns

The bounded context `meetings`: the tables `kg_meetings`, `kg_transcript_segments`, `kg_audio_chunks` and `kg_enhance_runs` (migration `230_meetings_core`), reached through `@saas/db/meetings`. Wire types are in `@saas/contracts/meetings`. Only `kg_meetings` is written today.

## Routes

All under `/v1/organizations/{org}`, in the `{ data, meta }` envelope.

| Method and path | What it does | Policy action |
|---|---|---|
| `POST /meetings` | Create the meeting's page through pages-worker (`title?`, default `Meeting <date>`; `parentId?`), then its row in state `idle`; 201 `{ meeting }` | `meeting.write` (and pages-worker's `page.create`) |
| `GET /meetings?cursor&limit` | Meetings newest first, leaving out those whose page is in the trash; `{ meetings, nextCursor }` | `meeting.read` and `page.read` |
| `GET /meetings/{mtg_id}` | One meeting, after pages-worker confirms the actor can open its page | `meeting.read` (and pages-worker's `page.read`) |
| `GET /health` | Whether the four bindings are configured | none |

A meeting that does not exist, one the actor may not see, a malformed id and an unknown organization all answer 404 `not_found`, as pages-worker answers for a page. A request made through an agent connection (`x-agent-connection-id`) answers 404 until KG-9. A missing binding answers 503.

## Depends on

- **pages-worker** — creates, reads and trashes the meeting's page as the actor
- **membership-worker** — the caller's role facts
- **policy-worker** — decisions on `meeting.*` and `page.read`
- **db-migrate** — applies `230_meetings_core`
- **cloudflare-d1** — the platform database

## Depended on by

- **api-edge** — the meetings facade (`src/meetings-facade.ts`)

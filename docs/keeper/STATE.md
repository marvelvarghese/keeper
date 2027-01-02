# Keeper: where things stand, and how work lands

Read this before changing anything. It records what is built, what is live,
how a change gets from a branch to production, and the traps already hit.
Keep it current: every pull request that changes one of these facts edits
this file in the same commit.

Last updated: 2026-12-11, after `keeper-files` (KF-1 through KF-10, PRs #12–#21) closed `keeper-core` KP1 on stage.

## 1. The product

Keeper is an open-source workspace of pages and databases in the Notion
mould, with an MCP server so agents read and write the same workspace with
the same permissions. AFFiNE and AppFlowy are references for features and
feel; no code is taken from them.

The roadmap is one epic per milestone, indexed in
[`specs/epics/README.md`](../../specs/epics/README.md). The parity ledger,
one row per thing a Notion user does, is
[`specs/epics/keeper-core/parity-check.md`](../../specs/epics/keeper-core/parity-check.md).

## 2. What is live

| | Stage | Prod |
|---|---|---|
| App | https://keeper-web-console-next-stage.cookpool.workers.dev | https://keeper-web-console-next-prod.cookpool.workers.dev |
| API (the only public Worker) | https://keeper-api-edge-stage.cookpool.workers.dev | https://keeper-api-edge-prod.cookpool.workers.dev |

- Repository: `marvelvarghese/keeper` (private until the release epic makes
  it public). Default branch `main`; every merge deploys stage, then prod.
- Orunbase workspace `keeper` (`ws_P02N2KWX`) in account
  `openproduct-3qgmqphg`. Cloudflare account: the `Marvelvarghese18`
  connection, workers.dev subdomain `cookpool`.
- Built from `cirrus-baseline` `baseline-v29`.

**Signing in.** There are no passwords: sign-in is an email code
of eight digits (`SIGN_IN_CODE_LENGTH`, KR-14), or OAuth. On **stage**, `DEBUG_DELIVERY` is on: no email is sent, and the
API returns the code (the app shows "Dev code: …" under the field). On
**prod** no email can be delivered yet (`EMAIL_FROM_ADDRESS` is the
`example.com` placeholder) and no OAuth client secret is set, so **nobody can
sign in on prod**. Fixing that is the first task of the release epic and needs
the owner (a sending domain, or Google OAuth credentials). Test on stage
with throwaway `…@example.com` addresses.

## 3. What is built (as of keeper-core KP1 + keeper-files KF1–KF3)

| Area | Where | State |
|---|---|---|
| Workspaces with members, roles, invitations, rename | membership-worker, identity-worker, api-edge | done (PR #4, #9) |
| First sign-in creates "<name>'s workspace"; an invite sign-in does not | identity-worker `src/first-workspace.ts` | done |
| Pages tree, Yjs documents, block projection, versions, favourites, recents, trash | `apps/pages-worker`, migration `200_pages_core` | done (PR #5) |
| Pages at the edge, rate families `pages` (300/3000) and `pages_doc` (240/3000), `client.pages` in the SDK | api-edge `src/pages-facade.ts`, `packages/sdk/src/pages.ts` | done (PR #7) |
| The Keeper app replacing the baseline console: sign-in, welcome, Home, sidebar, Settings dialog | `apps/web-console-next` | done (PR #6) |
| Page tree, page screen, BlockNote editor, autosave, Home recents and favourites, trash, cmd-K by title | `apps/web-console-next` | done (PR #10) |
| Identity worker internal (was public on workers.dev) | identity-worker template, `tests/config-worker/src/internal-workers.test.ts` | done (PR #8) |
| R2 buckets (`keeper-files-stage`/`prod`), `kp_files` table, upload/signed download/Range, `POST /seed`, cover grammar | `infra/terraform/cloudflare-r2`, migration `210_pages_files`, `apps/pages-worker`, `apps/api-edge`, `packages/sdk` | done (PR #12, #13, #14) |
| Shared block schema (`callout`, `bookmark`, `pageLink`), file/image/video uploads, SSRF-safe link previews & bookmark block | `packages/blocks`, `apps/pages-worker`, `apps/web-console-next` | done (PR #15, #16, #17) |
| Page covers (6 light/dark presets + uploaded covers), live `pageLink` sub-page links, light/dark code blocks, `seq === 0` seed guard, real-pointer drag-and-drop verified | `apps/web-console-next` | done (PR #18, #19, #20) |
| Meetings vocabulary: a meeting is a page plus a `kg_meetings` row; create, get, list; `meeting.read/write/enhance` policy actions; edge rate family `meetings` (120/1200); `client.meetings` | `apps/meetings-worker`, migration `230_meetings_core`, api-edge `src/meetings-facade.ts`, `packages/sdk/src/meetings.ts` | KG-2 (in review) |
| Meeting audio: chunk upload to R2 (files bucket, `meetings/` prefix), Workers AI Whisper transcription in the background, on Stop and by a `*/2` cron sweeper (no Queue), audio deleted once transcribed, transcript paging, `meeting.audio_seconds` metered; edge rate family `meetings_audio` (10/600) | `apps/meetings-worker` (`src/handlers/audio.ts`, `src/transcription.ts`, `src/sweeper.ts`, `src/stt/`), api-edge `src/meetings-facade.ts`, `packages/sdk/src/meetings.ts` | KG-3 (in review) |
| Enhance: `POST …/meetings/{id}/enhance` writes "Enhanced notes" (Summary, Decisions, Action items, General template) after the member's notes through pages-worker, attributed `via = meetings-worker` on the page version (`x-internal-caller`, service binding only); re-runs replace their own blocks (409 `enhanced_notes_edited` without `confirm`); Anthropic (`@anthropic-ai/sdk`, streamed, server-side refusal fallback) behind `MEETINGS_LLM_PROVIDER`/`MEETINGS_LLM_MODEL`, key `MEETINGS_LLM_API_KEY` (owner-set; absent → 503 `llm_not_configured`); `meeting.llm_tokens` metered; `GET …/enhance-runs`; edge rate family `meetings_enhance` (10/100) | `apps/meetings-worker` (`src/handlers/enhance.ts`, `src/llm/`, `src/enhance/`), pages-worker append `replaceBlockIds` + `versionId`, migrations `240_pages_version_via`, `250_meetings_enhance_blocks`, api-edge, `packages/sdk/src/meetings.ts` | KG-4 (in review) |
| MCP meeting tools: `list_meetings`, `get_transcript` (`<keeper-meeting-transcript … untrusted-content="true">`, `[mm:ss] speaker: text`, paged), `enhance_meeting` (write connections only); meetings-worker accepts `x-agent-connection-id` from mcp-worker only (internal host + `x-internal-caller`), checks the connection like pages-worker, forwards it on every page call (confinement is pages-worker's), lists only what the member can open inside the connection's tree (pages-worker's `readable-pages`, KG-31; ≤50 per page); an agent's Enhance is attributed to the agent (`agc_…`), not `via = meetings-worker` | `apps/mcp-worker` (`src/meetings-client.ts`, `src/tools.ts`, `MEETINGS_WORKER` binding + dependsOn), `apps/meetings-worker` (`src/agent.ts`) | KG-9 (in review) |
| The meeting screen: "New meeting" (sidebar, cmd-K); a page that holds a meeting (`GET …/meetings?pageId=`, `client.meetings.getByPage`) shows a meeting bar (Record/Stop, "Share a tab's audio" in Chromium, elapsed time, level, upload status, Transcript, Enhance), a recording indicator in the top bar, a transcript panel, and a per-workspace consent notice; mic + tab mixed in an `AudioContext` at 16 kHz mono, Opus WebM, one MediaRecorder per 30 s chunk (rotated, so each chunk is a whole file), uploads 2 at a time with 3 tries; Enhance pulls the page's document (`DocSync.refresh`) so its section shows without a reload | `apps/web-console-next` (`src/lib/meetings/`, `src/components/meetings/`), meetings-worker list handler, `packages/sdk/src/meetings.ts` | KG-5 (in review) |
| Meeting templates: five built-ins in code (General, 1:1, Standup, Interview, Customer call; `builtin:<slug>`), workspace templates in `kg_templates` (`tpl_…`, ≤ 50, name ≤ 80, instructions ≤ 8000, soft-deleted); `GET/POST …/meeting-templates`, `PATCH/DELETE …/meeting-templates/{id}`; `meeting.template.manage` (owner, admin); `PATCH …/meetings/{id}` `{ templateId }`; Enhance takes `templateId` (else the meeting's, else General; unknown/deleted → 422 `unknown_template`), remembers it on the meeting and the run; the system prompt is two blocks — fixed rules (cached) then the template, which may shape sections but not override the rules; the meeting bar's template picker; Settings → Workspace → Meeting templates (admins add/edit/delete, members read); `client.meetings.templates`, `client.meetings.update`; MCP `list_meeting_templates` and `enhance_meeting { templateId }` | `apps/meetings-worker` (`src/templates/`, `src/handlers/templates.ts`, `src/llm/prompt.ts`), migration `260_meetings_templates`, `packages/policy-engine`, api-edge `src/meetings-facade.ts`, `packages/sdk/src/meetings.ts`, `apps/mcp-worker`, `apps/web-console-next` (`src/lib/meetings/templates.ts`, `src/components/settings/meeting-templates-section.tsx`) | KG-8 (in review) |
| The live transcript, server side: `GET …/meetings/{id}/live` (WebSocket; token as the `bearer.<token>` subprotocol beside `keeper.v1`, resolved and stripped at the edge, never echoed; idempotency skipped; edge rate family `meetings_live` (10/200, durable); the edge relays the socket and closes it 4401 when identity refuses the token on a 60 s check); one `MeetingSession` Durable Object per meeting (SQLite-backed, hibernation API, one writer, viewers read-only, 2 min idle / 4 h cap); live provider `whisper-window` (4–6 s PCM windows cut at a quiet point, WAV to Workers AI Whisper, one in flight; no vendor, no secret), `workers-ai-stream` (Workers AI Deepgram Flux over the binding's WebSocket) typed but off; finals in `kg_transcript_segments` with `source = live`, empty-text coverage markers for silence (never listed); Stop closes the session first; the batch path skips chunks ≥ 90 % covered by live segments (audio deleted, seconds metered) | `apps/meetings-worker` (`src/live/`, `src/handlers/live.ts`, `src/stt/stream.ts`, `src/stt/workers-ai-stream.ts`, `src/transcription.ts`), `packages/db/src/meetings/live.ts`, `packages/contracts/src/meetings-live.ts`, api-edge `src/meetings-live.ts` | KG-6 (in review) |
| The live transcript in the app: an AudioWorklet (Blob URL) taps the recording's mix into 16 kHz PCM16LE 250 ms frames beside the 30 s chunks; the writer socket (`bearer.<token>` subprotocol) reconnects 1/2/5/5/5 s then goes offline, keeps 10 s of frames, sends `resume {offsetMs}` when audio was lost and `stop` on Stop; the transcript panel opens on Record and shows live segments with Live / Reconnecting… / Offline, merged with the stored transcript by seq; a page whose meeting records elsewhere (or was reloaded mid-recording) opens the panel with the stored segments and a viewer socket, polling every 5 s while it is not live | `apps/web-console-next` (`src/lib/meetings/pcm.ts`, `live-socket.ts`, `live-transcript.ts`, `capture.ts`, `src/components/meetings/`) | KG-7 (in review) |
| The desktop app (Memorize for macOS, Windows, Linux): a Tauri 2 shell whose window loads the hosted app (prod; `KEEPER_APP_URL` at build time for stage), remembers its size, native title bar; `keeper://w/<ws>/p/<pg>` and `keeper://w/<ws>/home` open in it (single instance); Cmd/Ctrl+Shift+K opens a quick note (`/quick-note`, a page through the outbox, offline too); "Copy desktop link" in the page menus inside the app; unsigned builds from `.github/workflows/desktop.yml` on a `desktop-v*` tag | `apps/desktop` (not an Orun component), `apps/web-console-next` (`src/lib/desktop.ts`, `src/lib/quick-note.ts`, `src/app/quick-note/`) | KN-6 (in review) |
| Native recording in the desktop app: a `keeper-audio` crate captures the mic (cpal) and the call's audio (ScreenCaptureKit on macOS 13+, WASAPI loopback on Windows, a PulseAudio/PipeWire monitor through ALSA on Linux, best effort), mixes to 16 kHz mono and writes the browser's chunk format (30 s, Opus in a hand-written WebM, each a whole file) to `<app data>/audio/<meetingId>/<seq>.webm` with an `index.json`; the page drives it through seven `audio_*` commands and `audio://chunk`/`audio://pcm` events (the only IPC it has: one runtime capability, main window, app origin only), hands each chunk to the same path as a browser chunk (straight up online; KG-10's audio store and `audio.upload` op otherwise) and acknowledges it only once it is safe; sign-out calls `audio_wipe`; macOS explains Screen Recording before the system prompt; outside the desktop app the browser path is unchanged | `apps/desktop/src-tauri/keeper-audio`, `apps/desktop/src-tauri/src/audio.rs`, `apps/web-console-next` (`src/lib/meetings/native-capture.ts`, `src/components/meetings/`) | KG-11 (in review; Rust compiled by CI only) |
| Transcription on the device in the desktop app, opt-in: Settings → My account → Transcribe on this device downloads whisper.cpp's `ggml-base` model (148 MB, official Hugging Face repository at a pinned revision, SHA-256 checked before it is kept and again at load; URL a Rust constant) into `<app data>/models/`; with it on, each native chunk is transcribed by whisper-rs on one background thread (CPU only, `GGML_NATIVE=OFF`), its segments shown live (`audio://device-segment`, offline too) and sent **instead of its audio** (`PUT …/meetings/{id}/transcript/device/{chunkSeq}`, or a `transcript.device` outbox op offline), then the audio is deleted on the device; the server records the chunk as received and transcribed with no object (`r2_key` empty) so offsets and `ready` work, stores the segments with `source = device`, and meters nothing; no live socket for such a recording | `apps/desktop/src-tauri/keeper-whisper`, `keeper-audio/src/transcribe.rs`, `src-tauri/src/whisper.rs`, `apps/meetings-worker/src/handlers/device-transcript.ts`, `packages/db` (`storeDeviceTranscript`), `apps/api-edge/src/meetings-facade.ts`, `apps/web-console-next` (`src/lib/meetings/device-transcription.ts`, Settings) | KG-12 (in review; Rust compiled by CI only) |
| Voice typing in a page in the desktop app: hold Ctrl+Shift+Space or press the microphone, and what is said is written at the cursor as one undo step, with KG-12's model, on the device, in the member's language with their vocabulary; the sound is kept in memory only; not while a meeting is recorded | `apps/desktop/src-tauri/keeper-audio/src/dictation.rs`, `src-tauri/src/dictation.rs`, web-console-next `src/lib/dictation.ts`, `src/components/editor/dictation.tsx` | KY-4 |
| New note (the composer: type anything, save to the page suggested from its title, a new page, or a chosen page; append through the page's Yjs document, offline from the device copy; Undo) and Home as one column (write field, today, to-dos, recent pages) | `apps/web-console-next` (`src/lib/capture.ts`, `src/components/capture/`, `src/components/home/`) | KP-10 (#84, #85) |
| Import jobs: `POST …/imports` streams a zip (≤ 100 MB) to R2; an `ImportJob` Durable Object (pages-worker, SQLite-backed) runs `runImportStep` from its alarm, ≤ 25 entries or 20 s a step, resumable from `kp_import_items`; the zip is read by range, entries inflated under their declared size; a folder of Markdown becomes pages (front matter title, relative links → page links, images → files), written as each page's first update through `mergeUpdate`; `client.imports` | `apps/pages-worker` (`src/imports/`, `src/handlers/imports.ts`), migration `400_pages_imports`, api-edge `src/pages-facade.ts`, `packages/sdk/src/imports.ts`, `packages/contracts/src/imports.ts` | KR-4 (#142) |
| Notion import and Settings → Import: `source=notion` strips Notion's ids from names, reads part zips one level deep (streamed to their own R2 objects), turns each CSV into a database typed from its values (checkbox, number, date, select, multi_select, text) with its rows' values and pages; Settings → Import uploads a Notion zip, a Markdown folder (zipped in the browser with fflate) or a zip, and follows the member's imports (progress, problems, Open) | `apps/pages-worker/src/imports/` (`csv.ts`, `plan.ts`, `runner.ts`, `zip.ts`), `apps/web-console-next` (`src/lib/imports.ts`, `src/components/settings/import-section.tsx`) | KR-5 (#149) |
| Export: `GET …/pages/{id}/export?format=markdown|html&subtree=0|1` — one page as Markdown (title as front matter) or standalone HTML (`blocksToHtml` in `@saas/blocks/html`), or a readable subtree as a streamed zip (pages, files, databases as CSV) that imports back as the same blocks; the page menu's Export dialog; `client.pages.exportPage`; MCP `export_page` | `apps/pages-worker` (`src/handlers/export.ts`, `src/export/build.ts`), `packages/blocks/src/html.ts`, api-edge `src/pages-facade.ts`, `packages/sdk`, `apps/mcp-worker`, `apps/web-console-next` (`src/components/pages/export-dialog.tsx`) | KR-6 (#151) |
| Templates: `PUT`/`DELETE …/pages/{id}/template` (edit access) marks a page, `GET …/templates` lists the readable ones, `POST …/templates/{id}/use { parentId?, title? }` copies the template and its readable live sub-pages (≤ 200, else 413) parents first — titles, icons, covers, documents as each copy's first update (never on a seed), database properties, views, rows, values and relation links, and the files they show — with page links, inline databases and files inside the copy pointing at the copies; the page ⋯ menu's "Use as template", a chevron beside All pages' New page and the sidebar's +; MCP `create_from_template`; `client.templates` | `apps/pages-worker` (`src/handlers/templates.ts`), migration `460_pages_templates`, api-edge `src/pages-facade.ts`, `packages/sdk/src/templates.ts`, `packages/contracts/src/templates.ts`, mcp-worker `src/tools.ts`, web-console-next `src/lib/templates.ts`, `src/components/pages/new-page-menu.tsx` | KR-7 (#154) |
| Teamspace membership (routes only): `GET`/`PUT`/`DELETE …/projects/{prj}/members[/{usr}]` (a teamspace is a project; roles `project_admin`, `project_builder`, `project_viewer`; the last owner stays, 409), the policy actions for teamspaces, groups, SSO, SCIM and security, and `limit.projects` unlimited on every plan | membership-worker `src/handlers/project-members.ts`, `packages/db/src/membership/project-members.ts`, migration `470_billing_teamspaces`, `packages/policy-engine`, api-edge `src/org-facade.ts`, `packages/sdk/src/memberships.ts` | KT-1 |
| Pages in teamspaces: `GET`/`POST …/teamspaces`, `PATCH …/teamspaces/{prj}`, `/archive`, `/unarchive`, `/join`; `teamspaceId` on pages (create, move between sections with the subtree, `?teamspace=` on the list); the section is the base of effective access (open: members of the workspace read; closed and private: its people only, workspace owners included as nobody); meeting lists follow page access; live rooms check again when a teamspace or its people change | pages-worker `src/access.ts`, `src/handlers/teamspaces.ts`, `src/handlers/pages.ts`, `packages/db/src/pages/teamspaces.ts`, migration `490_pages_teamspaces`, membership-worker `src/teamspace-recheck.ts`, meetings-worker `src/pages-client.ts`, mcp-worker (`create_page`, `whoami`), `packages/sdk/src/teamspaces.ts` | KT-2 |
| Teamspaces in the app: a sidebar section per teamspace, the directory (Join), a teamspace's settings and people, Move to, Settings → Teamspaces for owners and admins; not yet checked signed in on stage | web-console-next `src/components/teamspaces`, `src/lib/teamspaces.ts` | KT-3 |
| Groups: `GET`/`POST …/groups`, `GET`/`PATCH`/`DELETE …/groups/{grp}`, `PUT`/`DELETE …/groups/{grp}/members/{usr}` and `…/projects/{prj}/groups/{grp}`; pages shared with `{ groupId }`; the authorization context carries a person's groups and their teamspace roles; Settings → Groups; not yet checked signed in on stage | membership-worker `src/handlers/groups.ts`, `packages/db/src/membership/groups.ts`, migration `510_membership_groups`, pages-worker `src/access.ts`, `packages/sdk/src/groups.ts`, web-console-next `src/components/settings/groups-section.tsx` | KT-4 |
| Audit log and security settings: Settings → Audit log (names, filters by person, `kind` and dates, CSV) and Settings → Security for owners and admins; `GET`/`PATCH …/workspace-settings`, `POST …/workspace-settings/unpublish-all`; guests, publishing, export and who creates teamspaces, enforced by the routes (403 `turned_off_by_workspace`); audit entries name no page under a restriction; not yet checked signed in on stage | pages-worker `src/handlers/workspace-settings.ts`, `src/unnamed-events.ts`, migration `550_pages_workspace_settings`, events-worker `src/pagination.ts`, api-edge `src/member-names.ts`, `packages/sdk/src/workspace-settings.ts`, web-console-next `src/components/settings/{audit,security}-section.tsx` | KT-5 |
| Email domains and single sign-on: verified domains (TXT), joining by domain, OpenID Connect and SAML connections, Require single sign-on; `…/domains`, `…/sso/connections`, `/v1/auth/sso/…`, `/v1/auth/joinable-workspaces`; OpenID Connect waits for `SSO_ENCRYPTION_KEY` (identity-worker runbook); not yet tried with a real provider or on stage | identity-worker `src/sso`, `src/handlers/sso-*.ts`, `packages/db/src/identity/sso.ts`, migration `560_identity_sso`, membership-worker `src/handlers/internal-members.ts`, `packages/sdk/src/sso.ts`, web-console-next `src/components/settings/sso-section.tsx` | KT-6 |
| SCIM 2.0 provisioning: `/scim/v2/{org}/Users`, `/Groups` (and `ServiceProviderConfig`, `ResourceTypes`, `Schemas`) with a workspace's `scim_…` token, which opens nothing else; `…/scim/tokens` and Settings → Security → SCIM provisioning; deactivating someone removes them and ends their sessions; edge rate families `scim`, `scim_ip`; not yet tried with a real provider or on stage | api-edge `src/scim-facade.ts`, identity-worker `src/scim/users.ts`, `src/handlers/scim-tokens.ts`, membership-worker `src/handlers/scim-groups.ts`, `packages/contracts/src/scim.ts`, migration `710_identity_scim`, `packages/sdk/src/scim.ts`, web-console-next `src/components/settings/scim-section.tsx` | KT-7 |
| Who spoke: the web recorder measures the microphone and the call apart and sends `?activity=` with a chunk and `source` on the live socket; segments say `me` or `them`; one source, no labels. The desktop recorder does the same, in Rust; not yet tried with a real call | `packages/contracts/src/meetings-activity.ts`, web-console-next `src/lib/meetings/activity.ts`, meetings-worker `src/transcription.ts`, `src/live/session.ts`, `apps/desktop/src-tauri/keeper-audio/src/activity.rs` | KV-2 |
| A meeting's language, and vocabularies (own 50, workspace 100) for the speech model and Enhance: `…/meeting-vocabulary`; speakers' names, `PUT …/meetings/{id}/speakers/{key}`; `DELETE …/transcript`; search and copy in the panel | meetings-worker `src/handlers/vocabulary.ts`, `transcript.ts`, `packages/db/src/meetings/speech.ts`, `transcripts.ts` | KV-3, KV-4 |
| Automatic notes from the meeting's Durable Object, on by default, and images in Enhance; dormant without `MEETINGS_LLM_API_KEY` (not set on stage on 2026-12-22, so never seen there) | meetings-worker `src/auto-notes.ts`, `src/enhance/images.ts` | KV-5 |
| Transcript retention, a member's and a workspace's, never by default; a transcript made elsewhere as a meeting (`POST …/meeting-imports`) | meetings-worker `src/sweeper.ts`, `src/import/`, `packages/db/src/meetings/transcripts.ts` | KV-6, KV-7 |
| Names from Google Meet: the web clipper, once the member turns it on, tells the recording page who Meet shows speaking; names go beside each chunk (`x-meeting-names`) and name the call's lines before the meeting is ready; `MEETINGS_NAMES`, off on prod; never tried in a real call | web-clipper `src/meet*.ts`, `src/names*.ts`, `packages/contracts/src/meetings-names.ts`, meetings-worker `src/spoken-names.ts` | KV-9 |
| Speakers of a one-source recording told apart after Stop by one Nova-3 request; its audio is kept until then, 24 hours at most (`MEETINGS_SPEAKER_PASS`) | meetings-worker `src/final-pass.ts`, `src/audio/webm.ts`, `packages/db/src/meetings/final-pass.ts` | KV-8 |
| A notice to paste when recording others (own text, the workspace's, required by it), and a link in it with which anyone in the meeting sees, signed out, who records and stops it for good (`/r/<token>`, `/v1/public/recordings/{token}[/stop]`, `…/meetings/{id}/participant-link`); later audio answers 409 `recording_stopped` | web-console-next `src/lib/meetings/notice.ts`, `src/components/public/recording-page.tsx`, `src/app/r`, meetings-worker `src/handlers/participants.ts`, `packages/db/src/meetings/participant-links.ts`, api-edge `src/public-recordings-facade.ts`, migrations `630_meetings_notice`, `640_meetings_participant_links` | KW-1, KW-2 |
| Recording rules: owners and admins say which meetings may be recorded (someone from outside, a domain, title words, no calendar event → warn, confirm or block), Settings → Recording and AI; checked by the server at the start and on all that arrives; changes in the audit log | meetings-worker `src/rules.ts`, `src/handlers/rules.ts`, `packages/db/src/meetings/rules.ts`, migration `650_meetings_recording_rules`, web-console-next `src/components/settings/recording-section.tsx`, `src/components/meetings/recording-gate.tsx` | KW-3 |
| A workspace's choices for its meetings: AI notes and questions on or off, who reads a transcript, retention and the notice, in Settings → Recording and AI and in the audit log | meetings-worker `src/workspace-choices.ts`, `src/handlers/prefs.ts`, migration `660_meetings_workspace_ai`, web-console-next `src/components/settings/workspace-choices.tsx` | KW-4 |
| Numbers hidden in transcripts, off by default: cards, IBANs, US social security numbers, phone numbers and email addresses are replaced by `[card number]` and the like before anything is stored; Settings → Meetings for one's own, Settings → Recording and AI for everyone | meetings-worker `src/hide-numbers.ts`, migration `670_meetings_hide_numbers`, web-console-next `src/components/settings/` | KW-5 |
| The recording notice posted once in the Google Meet call open in the same browser, by the web clipper, where someone turned that on in its popup; otherwise the notice's card says why not, beside Copy | `apps/web-clipper` (`src/notices.ts`, `src/post-notice.ts`), web-console-next `src/lib/meetings/meet-notice.ts`, `packages/contracts/src/clipper.ts` | KW-6 |
| Slides of a shared tab or window beside the transcript, off until the member asks: a frame every 5 seconds is compared on the device, and one that changed and stood goes up as a WebP file of the page, at most 100 a meeting; never a whole screen; each can be deleted, and all go with the transcript. `GET`/`POST …/meetings/{id}/snapshots`, `DELETE …/snapshots/{snp}`; Settings → Recording and AI switches them off | web-console-next `src/lib/meetings/{slides,slide-capture,slide-queue}.ts`, `src/components/meetings/slide-card.tsx`, meetings-worker `src/handlers/snapshots.ts`, `src/snapshots/`, `packages/db/src/meetings/snapshots.ts`, migration `870_meetings_snapshots`, pages-worker `src/handlers/files.ts` | KY-1 |
| Slides in the notes: Enhance is given up to 20 with their moments and places some as image blocks (`[[slide 3]]`, made a block by the server); the chat looks at them (`look_at_slides`); deleting one asks first when the page shows it. Needs `MEETINGS_LLM_API_KEY`, so Enhance and the chat were never seen with one on stage; slides in a page, and how they leave it, were | meetings-worker `src/enhance/slides.ts`, `src/snapshots/pictures.ts`, `src/chat/tools-meetings.ts`, pages-worker `src/doc/merge.ts` (`takePicturesOut`) | KY-2 |
| The web clipper: a browser extension (Chrome, Firefox) that saves an article or a selection as a page, signed in with a delegated session (`POST /v1/auth/sessions/delegate`, 90 days, may only list workspaces and pages and create a page: `isDelegatedRoute`) made on `/clipper/connect`; Settings → My account → Connected apps lists and revokes them; loaded unpacked until it is in the stores | `apps/web-clipper`, identity-worker `src/handlers/delegated-sessions.ts`, api-edge `src/resolve-actor.ts`, `packages/contracts/src/clipper.ts`, migration `700_identity_delegated_sessions` | KU-8 (in review) |
| A member's own People, Companies and Tasks: ordinary databases under a restricted *Knowledge* page, found again by id (`kp_role_databases`); `GET`/`POST …/knowledge`, `PUT`/`DELETE …/knowledge/{role}`; offered once on Home, and in Settings → People and tasks (turn off, or use a database they have) | pages-worker `src/knowledge/roles.ts`, `src/handlers/knowledge.ts`, migration `580_pages_knowledge`, `packages/contracts/src/knowledge.ts` (columns and matching), `packages/sdk/src/knowledge.ts`, web-console-next `src/components/home/home-knowledge.tsx`, `src/components/settings/knowledge-section.tsx` | KE-1 |
| The people in a recorded calendar meeting go to its member's own People and Companies, linked to the meeting, from the sweeper; past meetings only after the member agrees (`GET`/`POST …/meeting-people`). **On in stage, off in prod** (`KNOWLEDGE_FILL` in meetings-worker's template) until the privacy page says so | meetings-worker `src/fill-people.ts`, migration `690_meetings_fills`, pages-worker `src/knowledge/{attendees,fill}.ts`, migration `680_pages_row_fills` | KE-2 |
| Linked, on a person's or company's page and in its peek: their meetings and the pages that mention them, only those the reader can open; a link can be removed and is not put back (`GET`/`DELETE …/pages/{row}/linked`) | pages-worker `src/handlers/linked.ts`, `packages/db/src/databases/fills.ts`, web-console-next `src/components/knowledge/linked.tsx` | KE-3 |
| Action items as tasks: Enhance adds the member's own to their Tasks (or the meeting's teamspace's, set in its settings) instead of the to-do list; other people's are offered with a tick each under the notes (`GET`/`POST …/meetings/{id}/action-items`, `…/knowledge?teamspace=prj_…`) | meetings-worker `src/handlers/action-items.ts`, `src/enhance/due.ts`, pages-worker `src/knowledge/tasks.ts`, web-console-next `src/components/meetings/meeting-tasks.tsx`, `src/components/teamspaces/teamspace-tasks.tsx` | KE-4 |
| The to-do list as tasks: Home shows one list (due today with quick add, then *Later*), from every database that names the member. With a Tasks database of their own that is on, private or agreed to be shared, their to-dos are rows of it, copied once with their id (after `GET …/todos` has answered; `kg_todos.moved_at`); without one, or while others can open it, they stay on the plain list. No Tasks database is made for anyone | meetings-worker `src/handlers/todos.ts`, pages-worker `src/knowledge/todos.ts`, migrations `880_meetings_todos_moved` and `881_pages_tasks_sharing_asked_again`, web-console-next `src/components/home/home-todos.tsx` | KE-5 |
| The brief before a meeting with someone from outside, under the next meeting on Home and on the meeting's page until it is recorded: who, last time and its decisions, open tasks with them, and up to three points the model writes from the last three meetings' notes, each with its page; `POST …/meeting-briefs`. The points are kept for an invite (`kg_meeting_briefs`, migration 740) and need `MEETINGS_LLM_API_KEY`; the rest does not | meetings-worker `src/handlers/brief.ts`, `src/brief/compose.ts`, pages-worker `src/knowledge/brief.ts`, web-console-next `src/components/meetings/meeting-brief.tsx` | KE-6 |
| What was left open comes back before a meeting, colleagues included, without a model: the member's own action items and boxes, the others', open questions, and up to two unfinished pages, from the member's own earlier meetings with the same people, of the same series or of the same title; a meeting made by hand by its title. On Home under the next meeting, or the next within three days when today has none left, and on the meeting's page until it is recorded | pages-worker `src/knowledge/remember.ts`, meetings-worker `src/brief/remember.ts`, `src/handlers/brief.ts`, web-console-next `src/components/meetings/meeting-brief.tsx`, `src/components/home/home-day.tsx` | KE-9 |
| Draft follow-up, in a page's "…" menu and on a meeting's bar once it has notes: a message written from the page, never the transcript, which the member changes, copies or opens in their mail app; `…/follow-ups`. Private to the member, kept 30 days (`kx_drafts`, migration 810); without a model it is put together from the notes' own lines. Nothing sends it | meetings-worker `src/handlers/follow-ups.ts`, `src/follow-up/compose.ts`, web-console-next `src/components/meetings/follow-up.tsx` | KX-2 |
| Share with attendees, in a page's Share, for whoever made the meeting from their calendar: the people of the invite, none ticked, each given view through the ordinary Share route; and whether guests of the page read the transcript (`kg_meetings.transcript_for_guests`, migration 820), off until ticked, never where the workspace keeps transcripts to who recorded | meetings-worker `src/handlers/share.ts`, `openToGuests` in `src/workspace-choices.ts`, web-console-next `src/components/meetings/share-attendees.tsx` | KX-4 |
| A recurring meeting filed where its last one was: once its member puts one somewhere, its page offers to file every one of the series there (saying first who else reads there), and each new one is moved there as it is made, as the member. It keeps the template too (`kg_series`, migration 830). A place others can read now, when the member was told only they could, takes no more until they agree, and only pages the member made are moved. When the place is gone or no longer theirs to edit, the meeting stays at the top and its page says so | meetings-worker `src/handlers/series.ts`, `seriesId` from integrations-worker's calendars, web-console-next `src/components/meetings/series-filing.tsx` | KX-5 |
| Meeting notes posted to one of the workspace's Slack channels when they are ready: the title, up to five points of the Enhanced notes and a link; never the transcript, the member's own lines or a page under a restriction. For a teamspace (its managers choose, in its settings) or a member's own recurring meeting (its page's "…" menu); `…/note-posts`. Once for a meeting and a channel (`kx_note_rules`, `kx_note_posts`, migration 840), as whoever chose it, with the access they have then; not a meeting that had notes before the channel was chosen; paused until chosen again when the channel gets a new webhook or the teamspace is less open; a skipped or failed one says why where the channel is chosen | meetings-worker queues it with the notes, pages-worker `src/slack/notes.ts` sends it from the workspace's scheduler, web-console-next `src/components/meetings/note-posts.tsx` | KX-6 |
| **Built and off**: Send on a follow-up, from the member's own Gmail or Outlook, asked for the first time they press it and apart from the calendar (`gmail.send`, `Mail.Send`; `…/integrations/mail`, migrations 850 and 860). Offered to nobody until a mail client's id and secret are set (integrations-worker's runbook). It sends the version the member saw or nothing, once: `draft` → `sending` → `sent`, a draft again when it was certainly not sent, `unknown` when the provider did not say, which only the member can settle | meetings-worker `src/handlers/follow-ups.ts`, `src/mail-client.ts`, integrations-worker `src/handlers/mail.ts`, `src/mail/`, web-console-next `src/components/meetings/follow-up-send.tsx` | KX-3 |
| Share a person or company of one's own with a teamspace: chosen values are copied to the teamspace's People or Companies (made with the first one), matched by address or domain, with a choice where two differ; the private row stays and nobody there can tell it exists (`GET`/`POST …/pages/{row}/share`). Merge two rows of one database (`GET`/`POST …/pages/{row}/merge/{other}`). Migration 730 | pages-worker `src/handlers/share.ts`, `src/handlers/merge.ts`, web-console-next `src/components/knowledge/{linked,share-row,merge-rows}.tsx` | KE-7 |
| The chat's loop: `GET`/`POST …/chats`, `GET`/`PATCH`/`DELETE …/chats/{chat}`, `POST …/chats/{chat}/messages` (202; edge family `chat_ask` 10/100), `/stop`, and `GET …/chats/{chat}/live` (WebSocket as the live transcript's; family `chat_live` 30/300). A conversation is one member's. A `Conversation` Durable Object runs one model turn and at most three tool calls per alarm, 12 steps at most; a dropped socket gets the answer so far. A `script` in the question (never on prod) replaces the model, not the tools: how the chat is checked on stage without `MEETINGS_LLM_API_KEY` | `apps/meetings-worker/src/chat/`, `src/handlers/chat.ts`, migration `570_meetings_chat`, `packages/contracts/src/chat.ts`, api-edge `src/meetings-facade.ts`, `packages/sdk/src/chats.ts` | KH-1 |
| What the chat reads: pages, databases and transcripts, each call as the member and decided by pages-worker when it runs; results numbered, and an answer keeps only citations of those numbers, no other link or address. A meeting being recorded is read from its last minutes, from the lines stored so far (KH-6) | meetings-worker `src/chat/tools*.ts`, `sources.ts`, pages-worker `src/handlers/readable.ts` (`readable-databases`), `packages/contracts/src/database-values.ts` (shared with mcp-worker) | KH-2 |
| The chat panel, from the sidebar and cmd-J: in the second card (KL-1), all of the screen on a phone; what it asks over (this page, a teamspace, everything) above the input; earlier chats, kept on the device to read offline. An answer is drawn from nodes that have no links or images (`@saas/blocks/answer`), so only its sources can be opened. Ask your meetings asks here | web-console-next `src/components/chat/`, `src/lib/chat/`, `packages/blocks/src/answer.ts` | KH-3 |
| About me: a private page in Knowledge that Enhance and the chat read once the member turns it on in Settings → People and tasks (`PUT …/knowledge/about`), with a first draft from their own meetings (`POST …/about-me-draft`, needs `MEETINGS_LLM_API_KEY`). MCP tools `find_person` and `find_company`: by name, address or domain, with values and linked pages, within the connection's page tree | pages-worker `src/handlers/{knowledge,find-known}.ts`, meetings-worker `src/handlers/about-me.ts`, mcp-worker `src/database-tools.ts`, web-console-next `src/components/settings/about-me.tsx` | KE-8 |
| All meetings under the week on Meetings: by month with Load more, Mine or Everyone, search by title and notes, offline too; `GET …/meetings?mine=1` and `filedUnder`, `GET …/search?only=meetings` | meetings-worker, pages-worker, `apps/web-console-next` (`components/meetings/all-meetings.tsx`) | KG-32 (#236) |
| Meetings in the sidebar: the five latest and the one being read; an unfiled meeting is not in the page tree (`GET …/pages?meetings=filed`); filed under a page or in a teamspace by dragging or *Move to*, which has *Under a page…* for every page | pages-worker, meetings-worker, `apps/web-console-next` (`lib/meetings/filing.ts`, `components/meetings/sidebar-meetings.tsx`) | KG-33 (#248) |
| One card beside the page from 768px up: another page (Cmd or Ctrl click, or Open beside in a page's menu; `?beside=` in the address), a database's row with arrows through its view, Ask, comments, history or a transcript, one at a time; its width is dragged and kept on the computer; under 1240px the side menu steps aside for it, under 900px it lies over the page | web-console-next `src/lib/beside.ts`, `src/components/app/{beside,beside-page,use-second-card,use-panel-host,split-handle,use-menu-over}`, `src/lib/row-order.ts` | KL-1, KL-2 |
| What the chat proposes to change: an addition to a page, blocks replaced, a new page, rows added or changed. Kept in the answer as the blocks and values that would be written; `POST …/chats/{chat}/messages/{msg}/proposals/{id}/apply` and `/undo` write them as the member, and only while what they change is as it was shown. `POST …/pages/{id}/blocks` takes `expectedSeq` (409 `page_changed`), a restore `?expectedSeq=`, a page's delete `?untouchedSince=&title=`; `row-changes` is internal, and so is sync-worker's `/internal/rooms/{org}/{page}/save`, which has the room save what is typed before such a write. A page's history names the chat (`via` `keeper-chat`) | meetings-worker `src/chat/tools-propose.ts`, `proposals.ts`, pages-worker `src/handlers/row-changes.ts`, `packages/blocks/src/proposed.ts`, web-console-next `src/components/chat/proposal.tsx` | KH-4 |
| Prompts saved for the chat: `GET`/`POST …/chat-prompts`, `PATCH`/`DELETE …/chat-prompts/{id}`. A member's own, or the workspace's (made by who holds `meeting.template.manage`), and six in code; run from the chat's input and a page's slash menu | meetings-worker `src/handlers/chat-prompts.ts`, `src/chat/prompts.ts`, migration `750_meetings_chat_prompts`, web-console-next `src/components/chat/prompts.tsx` | KH-5 |
| Fast or Deep for a question (`depth`), or one fixed for the workspace (`workspaceChatDepth` in meeting-prefs); a model for each may be set with `MEETINGS_CHAT_FAST_MODEL` and `MEETINGS_CHAT_DEEP_MODEL`. How good answers are is measured by `pnpm quality` in `tests/meetings-worker` (needs `MEETINGS_LLM_API_KEY`): run it before the model or the prompt changes | meetings-worker `src/chat/model.ts`, migration `800_meetings_chat_depth`, `tests/meetings-worker/src/quality/` | KH-7 |

Not built yet, by epic: MCP (`keeper-mcp`); live cursors, history UI,
comments, inbox (`keeper-collab`); databases (`keeper-databases`); sharing,
guests, publish, full-text search, backlinks (`keeper-sharing`); import,
export, templates, prod sign-in, open-source release (`keeper-release`);
then the later parity epics.

## 4. The architecture in one screen

- `apps/api-edge` is the only public Worker. It authenticates the bearer
  token, rate-limits, and forwards to internal Workers over service bindings
  with `x-actor-subject-id`, `x-actor-subject-type` and `x-actor-email`.
  **Internal Workers trust those headers, so every internal Worker must keep
  `workers_dev: false` in stage and prod.** A test enforces it.
- Bounded-context Workers: identity, membership, projects, policy, config,
  events, webhooks, metering, billing, notifications, integrations, admin,
  and Keeper's own `pages-worker`, `mcp-worker` and `meetings-worker`.
  A meeting is a page plus one `kg_meetings` row: meetings-worker creates the
  page through pages-worker as the actor and asks pages-worker whether the
  actor can open it before answering about the meeting, so page access is
  meeting access. Authorization is: membership's
  authorization-context, then policy-worker's `authorize` with an action
  from `packages/policy-engine` (unknown actions are denied). Unauthorized
  answers 404, the same as "not found".
- Data: one D1 database per environment, migrations in
  `packages/db/src/migrations/NNN_<context>_<name>/up.sql`, registered with
  their SHA-256 in `packages/db/src/manifest.ts`, applied on merge by
  `infra/db-migrate`.
- **A page is a Yjs document.** `kp_page_docs.state_b64` is the source of
  truth; `kp_blocks` is a projection rebuilt in the same D1 batch by
  `mergeUpdate` in `apps/pages-worker/src/doc/merge.ts`, the only writer of
  page content. The app binds BlockNote to the document (fragment
  `PAGE_DOC_FRAGMENT = "document"`) and never creates content locally; new
  pages are seeded server-side, with a deterministic seed (KN-1,
  `seedUpdateForPage` in `@saas/blocks/seed`: Yjs client 0, block id
  `seed-<12 hex of the page id>`) that a browser can make byte-identically.
  `POST …/pages` accepts a client-chosen v4 `id`; the same create again
  answers 200, a clash 409. `appendBlocksUpdate` adds blocks without
  touching existing ones; projection reads a copy, never the stored doc.
- The app (`apps/web-console-next`) is Next 15.0.3 on a React 19 RC pin,
  fully client-rendered, calling the edge cross-origin through `@saas/sdk`
  with a bearer token from `localStorage`. Routes: `/login`, `/welcome`,
  `/invite/[token]`, `/create-workspace`, `/w/[workspace]/home`,
  `/w/[workspace]/p/[pageId]`; Settings is `?settings=account|workspace|members`.
  A meeting page is an ordinary page route: the app asks
  `GET …/meetings?pageId=` (KG-5) and shows the meeting bar when one answers.
  While recording (KG-7) it also holds a WebSocket to the edge's
  `…/meetings/{id}/live` (the bearer token as a subprotocol) and sends PCM
  from an AudioWorklet.
  Offline (KN-2): a service worker (`public/sw.js`, production only) and,
  per opened page, a `y-indexeddb` copy of its document
  (`keeper:<usr>:<org>:doc:<pg>`) opened before the server's and merged by
  state vector; a persisted query cache (`keeper:<usr>:query-cache`) so the
  frame and a visited page paint offline; a sync indicator in the top bar.
  Tree changes (KN-3) go through an ordered outbox (`src/lib/outbox.ts`,
  IndexedDB `keeper:<usr>:<org>` store `outbox`, one Web Lock per person and
  workspace), online or offline, shown optimistically and rolled back with
  one toast on a refusal; pages are created with client ids and seeded on
  the device with the deterministic seed.
  The offline set (KN-4, `src/lib/offline-set.ts`): pages opened in 14 days
  and favourites, capped at 200 pages or 50 MB, fetched one at a time when
  idle into their `y-indexeddb` copies (records in
  `keeper:<usr>:<org>:offline`); saves the server refuses for good are kept
  and listed under Settings → My account → Unsynced changes (Export as
  Markdown, Discard); sign-out deletes every `keeper:<usr>:*` database (from a
  `localStorage` registry, so Firefox < 126 too) and the SW's page caches.
  Installable (KN-5): the manifest (`src/lib/web-manifest.ts`, served per
  request by `/manifest.webmanifest` with the configured product name) has
  PNG icons 192, 512 and maskable 512 plus an apple-touch-icon, drawn from
  the mark by `scripts/icons.mjs` and committed in `public/icons/`;
  `start_url` `/?source=pwa`, shortcuts `/?action=new-page|search`. The
  workspace menu shows "Install app" only where the browser can install
  (`src/lib/install.ts`), and a deploy's waiting worker raises "A new version
  of <product> is ready" with Reload (`src/lib/sw-update.ts`).
  Meetings offline (KG-10): New meeting is a `page.create` plus a
  `meeting.create` (client `mtg_` id, `pageId`) through the outbox, online or
  not; chunks recorded offline wait in `keeper:<usr>:<org>:audio` with an
  `audio.upload` op each, and Stop and Enhance follow them as ops.
  The desktop app (KN-6, `apps/desktop`) is a Tauri 2 window on the hosted
  app, so the same offline machinery runs in the system WebView; it adds
  `keeper://` links and a quick-note window. Its only IPC (KG-11) is native
  recording: seven `audio_*` commands and two events, granted to the main
  window on the app's origin only; KG-12 adds three `whisper_model_*`
  commands (the on-device transcription model) and two events to the same
  capability. The same crate is the iOS and Android app (KG-13): the hosted
  app again (not a bundle: risk KG-D, §7), the same seven `audio_*`
  commands, the microphone recorded natively (`keeper-mobile-audio`) so a
  meeting goes on with the screen locked.
  The app reads its workspace slug and page id from the pathname, not
  `useParams()` (see §7).
  The UI language is [`docs/keeper/ui-brief.md`](ui-brief.md).

The full map of the baseline (worker anatomy, edge facades, wiring,
migrations, console internals) is [`docs/keeper/baseline-map.md`](baseline-map.md).

## 5. How a change lands

One task, one branch, one pull request. Everything below is done with `git`,
`gh` and the `orun` CLI (or the Orunbase MCP tools).

1. **The task.** Each epic lists its tasks under its milestones in
   `specs/epics/<epic>/epic.yaml`, with a contract at
   `tasks/<KEY>.TaskContract.yaml` (`metadata.name: <KEY>`, `goal`,
   `affects`, `doneWhen`, `gates: []`). Create it in Orunbase before the
   branch: `orun task create --prefix <CODE> --adopt <KEY> --milestone <mls_…>
   --title "…" --brief "…" --contract tasks/<KEY>.TaskContract.yaml`.
   `affects` names components as `default/keeper/<component>` (component
   names are `metadata.name` in each `component.yaml`), plus plain paths for
   non-component files. Keep each `doneWhen` line under 200 characters or the
   contract silently fails to attach.
2. **The branch** is `orun/<KEY>-<slug>`, with the key in capitals as
   issued (`orun/KP-10-…`, not `orun/kp-10-…`): Orunbase binds a branch to
   its task only by that grammar, so a lowercase key records nothing and the
   task never leaves `ready`. **Every commit** ends with the
   trailer `Orun-Task: <KEY>` (and a `Co-Authored-By` line naming the agent).
3. **Before the PR:** run the touched suites (section 6), `typecheck`,
   `lint`, and `orun task check <KEY> --base origin/main` (run
   `orun catalog refresh` once per checkout first).
4. **The PR:** `orun pr open --task <KEY> --epic <epic-slug> --title "…"
   --body-file body.md` (it appends the manifest block). The body says what,
   why, what was checked with numbers, and what is known not to work.
5. **Review.** Changes to auth, sign-in, invitations, sharing or anything
   that crosses tenants get an independent review before merge. Fix what it
   finds on the same branch, with a test that fails before and passes after.
6. **Merge** only when every check is green and the PR is mergeable: squash.
   Never force-push a shared branch; merge `main` into it instead.
   Leave some seconds between two merges: `main`'s CI runs go one at a time in
   the order they came to wait (KR-26), which GitHub does not promise for two
   that come at the same moment.
7. **Watch the deploy** (`gh run list --branch main`, `gh run watch`). It may
   wait for the runs before it; one that hangs ends after 90 minutes. If a
   lane fails on something transient (a D1 `401 Authentication error` has
   happened once) and no newer run of `main` exists (section 7),
   `gh run rerun <id> --failed` once, then investigate.
8. **Verify on stage** in a browser with a throwaway account, and record
   what you saw in the PR or the epic's `IMPLEMENTATION-STATUS.md`. A parity
   row is only ticked after it was done on a deployed environment.

## 6. Tests

- Worker tests are jest under `tests/<component>`: `cd tests/<component> &&
  pnpm test`. The SDK, CLI and webhook-verifier use vitest in their package.
- **Every suite runs on every pull request and on main**, in
  `.github/workflows/tests.yml` (KR-12): the check is "every test suite".
  `ci.yml` alone does not do that: it runs a suite only when the suite's own
  files changed, and not at all where its component is `quick-check`.
- `tests/api-edge`, `tests/membership-worker` (and other suites that read a
  rendered config) need `pnpm --filter @saas/<worker> wire:fixture` first on
  a fresh checkout.
- `tests/pages-worker` runs the real router and repository on `node:sqlite`
  with every migration applied.
- The app's jest suite (`tests/web-console-next`) has no DOM: keep logic in
  plain `.ts` modules and test those.

## 7. Traps already hit

- **CI plans only components whose own files changed.** Changing a shared
  package (`packages/contracts`, `policy-engine`, `db`, `sdk`) does not
  redeploy the Workers that bundle it. Bump the last-line
  `# orun: redeploy <task> <stamp>` marker in each affected Worker's
  `component.yaml`.
- **Never rerun a run of `main`, or deploy its commit by hand, once a newer run
  of `main` exists**, waiting, running or done: it would deploy after the newer
  one and put its older Workers back. Merge a bump of the redeploy marker of
  each component that failed instead: the newer run does not plan them by
  itself. (A rerun uses its own commit's `ci.yml`: one from before KR-26 does
  not wait in the queue either.)
- **D1 limits:** at most 100 bound parameters per statement (use
  `selectWhereIn` from `@saas/db/d1` for `IN` lists); about 2 MB per row;
  `executor.transaction()` is not atomic, `executeBatch` is. The SQL
  executor cannot bind a BLOB: Yjs state is base64 text.
- **Migrations** are split on top-level `;` and run without a transaction:
  idempotent statements only, no triggers, no `;` or quotes inside comments.
  Never edit an applied migration; add the next number (200 is taken; use
  210 and up, in tens).
- **A service binding to a Worker that does not exist yet fails the deploy.**
  Land a new Worker before the binding that points at it.
- **Never edit a rendered `wrangler.jsonc`**; edit `wrangler.template.jsonc`.
  Never hand-edit `pnpm-lock.yaml` (merge `main`'s, then `pnpm install`),
  `console-artifact.pin.json`, `.rebrand/values.json`, or
  `ai/context/deployment.md`.
- **The deploy smoke** greps the app's `/` for
  `<meta name="application-name" content="Keeper">`. Keep it.
- **BlockNote 0.57** needs `@blocknote/mantine` with Mantine 8.3 (Mantine 9
  needs React 19.2). Its Markdown and HTML helpers need a DOM and do not run
  in a Worker; Markdown conversion on the server is Keeper's own.
- **Edge rate limits:** writes 60/min per token by default; document saves
  have their own family. A new chatty route needs its own family.
- **Do not run `pkill`/`killall` by pattern** on a shared machine; stop only
  the processes you started, by id.
- **Cloudflare R2 Terraform adoption:** the `r2-data` brokered token template
  is object-scoped (cannot create buckets), and Cloudflare Terraform provider
  v4 import IDs for `cloudflare_r2_bucket` are `account_id/bucket_name` (no
  `/default` suffix).
- **BlockNote 0.57 + `exactOptionalPropertyTypes` + Jest ESM:** extend the
  schema via `BlockNoteSchema.create().extend({ ... })` rather than spreading
  `defaultBlockSpecs` into `create()`, await dynamic imports of
  `@saas/blocks/server` and `@blocknote/server-util` sequentially in
  `pages-worker/src/doc/editor.ts` (`getEditor` → `createDocEditor`) to
  avoid Jest ESM linking races, and
  always load the server-seeded Yjs doc (`GET /pages/:id/doc`) before editing
  in tests so you never create a second root.
- **One editor schema (KB-1).** Every block, inline and style type is
  declared in `packages/blocks/src/schema.ts`; `@saas/blocks/server` and the
  app's `components/editor/schema.tsx` build from it and assert it at module
  load. A schema change bumps `BLOCKS_SCHEMA_VERSION` and adds
  `tests/pages-worker/src/fixtures/schema-shape-v<N>.json`, or the parity
  test fails. The browser's codeBlock default language is `javascript`, and
  the server's now is too (`CODE_BLOCK_DEFAULT_LANGUAGE`). The parity test
  imports the app's schema module into `tests/pages-worker` (jest maps `@/`
  and `@web-console-next/`, transforms `.tsx`, and skips ts-jest diagnostics
  for app and SDK files; `tsc` is kept out by a variable import specifier).
- **The schema-version guard (KB-1).** `kp_page_docs.schema_version` only
  rises; `POST …/doc` from an app with a lower `schemaVersion` (none = 1)
  answers 409 `schema_too_new` and merges nothing, and the app then goes
  read-only with "Reload to edit"; it also opens read-only when `GET …/doc`
  says the page is newer. Deploy pages-worker and the app together after a
  bump. keeper-offline (KN) relies on this for weeks-old cached apps.
- **The seed bytes are a contract (KN-1).** Every new page's seed is
  `seedUpdateForPage(pageId)` (`@saas/blocks/seed`), made the same in
  pages-worker and in an offline browser so the two merge as one root.
  `tests/blocks/src/seed.test.ts` pins its bytes and checks the workerd and
  browser bundles agree. A schema or BlockNote change that fails the pin
  changes what every new page starts from: plan it (a new seed client id),
  never re-pin. Pages seeded before KN-1 keep random seeds. A client page
  id must be a v4 UUID (`isClientPageId`); the primary key is global, so an
  id taken in another workspace answers a generic 409 and nothing else.
- **The service worker (KN-2).** `public/sw.js` imports `/sw-manifest.js`,
  which only `scripts/sw-manifest.mjs` writes, into `.open-next/assets/`
  after the OpenNext build (`next start` and `next dev` have none; the
  worker then caches at runtime only). Caches are `keeper-static-<build>`
  and `keeper-pages-<build>`; activation deletes every other `keeper-*`
  cache, and a document is stored only if its HTML names the worker's build.
  It never intercepts another origin (the edge API), `Authorization`
  requests, non-GETs or RSC fetches; offline data comes from IndexedDB only.
  `_headers` serves `sw.js` and `sw-manifest.js` with `no-cache`. A new
  worker waits; the update toast's Reload (KN-5) posts `SKIP_WAITING` and
  reloads once on `controllerchange`, only for a switch this tab asked for
  (another tab's switch never reloads this one). The in-app Browser pane
  refuses to register service workers; test in Chrome.
- **The PWA's icons are committed, not built (KN-5).** `public/icons/*.png`
  come from `pnpm -F @saas/web-console-next icons` (sharp, a devDependency
  used by that script only); change the mark, run it, commit the PNGs. The
  worker precaches them and `/` (the installed app's start_url). Setting
  `icons` in the layout's metadata drops Next's file-convention favicon
  link, so `/icon.svg` is listed there by hand; Next 15 renders
  `appleWebApp.capable` as `mobile-web-app-capable` only, so
  `apple-mobile-web-app-capable` is added through `other`. Keep
  `applicationName`: the deploy smoke greps `/` for
  `name="application-name" content="Memorize"`.
- **Cached HTML for another URL (KN-2, risk KN-B).** A cached App Router
  document served for another address hydrates without errors and keeps the
  URL, but `useParams()` and server-passed props carry the cached address's
  values; `usePathname()` is right. Read route ids from the pathname
  (`workspaceSlugFromPath`, `pageIdFromPath`) in anything under `/w/**`.
- **`typeof process` in the browser bundle is "undefined".** Next inlines
  `process.env.X` but provides no `process`; a `typeof process !== "undefined"`
  guard turns the value into `undefined` in the browser. Read
  `process.env.NODE_ENV` verbatim (`src/lib/sw-register.ts`). The same guard in
  `src/lib/app-config.ts` (`NEXT_PUBLIC_DEPLOY_ENV`) is inert in the browser;
  the runtime config from the layout covers it.
- **Local data (KN-2).** IndexedDB databases are all `keeper:<usr_id>:…`;
  sign-out deletes them (`wipeLocalData`). The persisted query cache is
  restored only when `<prefix>.offline-account`'s token tag matches the
  stored token. doc-sync's `onAcknowledged` is what advances a page's
  `acked` vector; anything beyond it is resent on open, so a missed
  acknowledgement costs a duplicate (idempotent) send, never a lost edit.
- **The outbox (KN-3).** Every tree action in `usePageActions` is an outbox
  op, online too: do not add a direct `client.pages.create/update/trash/…`
  call for the tree, or it can overtake an op made offline. Anything that
  asks the server about one page (its record, `getDoc`, `saveDoc`) must
  `await awaitPageCreated(orgId, pageId)` first: a page made on this device
  does not exist on the server until its create lands, and a 404 there would
  read as "gone" (doc-sync stops, the page screen says it doesn't exist).
  A refused op (any 4xx but 401 and 429) is dropped with the later ops that
  depend on it, never retried; 401 stops the outbox until the client changes.
  The seed chunk (`@saas/blocks/seed`, imported on demand at create) is in
  the service worker's precache; drop it and a page made offline opens as
  "Not available offline" until the network is back. The edge's replay store
  is keyed by caller, method, address and key (KR-18): a retry must go to the
  address the first try went to.
- **Local databases and the wipe (KN-4).** Every new `keeper:<usr>:*`
  IndexedDB database must be opened through code that calls `noteLocalDb`
  (`src/lib/local-registry.ts`) first — `bindLocalDoc`, `idbOutboxStore`,
  the query-cache persister and `idbOfflineStore` do — or sign-out misses it
  where `indexedDB.databases()` is missing (Firefox < 126). Do not add stores
  to the outbox's `keeper:<usr>:<org>` (a version bump strands tabs on the
  old build); open a new database. The offline set must never call
  `GET …/pages/{id}` in the background: it records a visit (recents), so
  it seeds page records from the recents/favourites lists instead
  (`seedPageRecords`, stale so a real open still asks). A 401 decides
  nothing: unsent pages stay listed, nothing goes to Unsynced changes.
  `wipeLocalData` deletes `keeper-pages-*` caches only; `keeper-static-*`
  holds no one's data.
- **The desktop app (KN-6).** `apps/desktop` has no `component.yaml` and
  no `package.json` on purpose: orun and turbo never see it, and a merge
  deploys nothing of it. It is built only by `.github/workflows/desktop.yml`:
  push a tag `desktop-v<version>` and the unsigned bundles (macOS universal
  arm64+x64 — one macOS runner at a time on this account — Windows, Linux) appear as that run's workflow artefacts and on a **draft**
  GitHub Release of the tag; "Run workflow" builds without a release
  (`app_url` input for a stage build). The window loads the hosted app, so
  the app's changes ship with the console, not with a desktop build. The
  `keeper://` rule lives twice (`src/lib/desktop.ts`, `src-tauri/src/links.rs`)
  and both are tested on `apps/desktop/link-cases.json`: change the table, not
  one side. The quick note closes by navigating to `/quick-note/done`, which
  the shell intercepts; keep that address. Signing (KN-7) is the owner's.
- **Native recording (KG-11).** The page reaches Rust only through the
  `keeper-audio` capability `src-tauri/src/lib.rs` adds at start
  (`remote.urls` = `<KEEPER_APP_URL origin>/*`, `local: false`, window
  `main`): `allow-audio-*` and `core:event:allow-listen`/`allow-unlisten`,
  nothing else. The commands are declared in `build.rs` (`AppManifest`), so
  none is callable without that capability; the list lives three times —
  `build.rs`, `audio::COMMANDS`, `native-capture.ts` `NATIVE_COMMANDS` — and
  tests compare them: add a command to all three. No machine here has Rust:
  the PR `check` job compiles and tests the workspace on Ubuntu, macOS and
  Windows, and only it sees the per-OS capture code. Linux needs
  `libasound2-dev` (cpal); libopus is built from source with cmake. A chunk
  stays on disk until it is safe — uploaded (2xx), or kept in KG-10's audio
  store with its `audio.upload` op — and only then does the page call
  `audio_chunk_done`; a new recording of the same meeting re-offers what is
  left. macOS grants Screen Recording only after the app restarts; until then
  the recording is mic-only with a note. `bundle.macOS.minimumSystemVersion`
  is 13.0.
- **On-device transcription (KG-12).** `whisper-rs` is pinned `=0.16.0`
  (its sys crate needs Rust 1.88; the app's `rust-version` is 1.88); it
  builds whisper.cpp with cmake and runs bindgen (libclang: `libclang-dev` on
  Linux in desktop.yml; Xcode's on macOS; the image's LLVM on Windows).
  `src-tauri/.cargo/config.toml` sets `GGML_NATIVE=OFF` — without it a CI
  build is tuned to the runner's CPU and the universal macOS build's x86_64
  half is compiled for the arm64 host. CPU only: no Metal/CUDA feature. The
  model's URL, size and SHA-256 are constants in
  `keeper-whisper/src/model.rs` (the page names none); a test in
  `tests/web-console-next` reads them. A chunk transcribed on the device is
  `pending` on disk (with its `<seq>.pcm`) and NOT announced to the page
  until the worker finishes it; Stop waits up to two minutes for those, then
  sends the rest as audio. Such a chunk's audio is never uploaded: its
  segments go instead, and the server writes a `kg_audio_chunks` row with an
  empty `r2_key` and `deleted_at` set (nothing for the sweeper, nothing
  metered). The device route takes the chunk's offset when it arrives, so
  the page sends a device-transcribed recording's chunks one at a time in
  seq order. A recording transcribed on the device opens no live socket
  (it would stream the audio). Three command lists to keep in step now carry
  ten entries (`build.rs`, `audio::COMMANDS`, `NATIVE_COMMANDS`).
- **The phone app (KG-13).** `apps/desktop/src-tauri` builds for iOS and
  Android too; `.github/workflows/mobile.yml` makes an unsigned simulator
  `.app` and a debug APK (Android on a pull request touching `src-tauri`;
  both on a `mobile-v*` tag or by hand — not on `desktop-v*`, the account
  has one macOS runner). `src-tauri/gen/` is generated in CI by
  `tauri ios init` / `tauri android init` and never committed: the app's
  additions are `Info.ios.plist` (background audio, the mic sentence,
  `WKAppBoundDomains` for prod and stage — service workers in WKWebView need
  it; a new console host must be added there) and the plugin's own
  `AndroidManifest.xml` (a `microphone` foreground service). The phones load
  the hosted app: the static export builds and runs
  (`apps/desktop/scripts/static-export-spike.sh`) but api-edge's CORS refuses
  the shell's origins (`tauri://localhost`, `http(s)://tauri.localhost`), so
  a bundle needs an edge change first. Desktop-only code is behind
  `cfg(desktop)` (the app crate) or `cfg(not(any(android, ios)))` (cpal in
  keeper-audio); the phones get no `whisper_model_*` commands. The page
  tells a phone by `__KEEPER_DESKTOP__.platform` (`isMobileShell`):
  `isDesktopApp` stays true there, because native recording keys off it.
  libopus for iOS needs `src-tauri/mobile/cmake/*.cmake` (via
  `.cargo/config.toml`); for Android, `ANDROID_NDK_HOME`.
- **App-bound domains and the phone layout (KG-18).** With
  `WKAppBoundDomains` in `Info.ios.plist`, WKWebView injects no user script
  at all — not Tauri's IPC, not `__KEEPER_DESKTOP__` — unless the webview
  sets `limitsNavigationsToAppBoundDomains`; `lib.rs` does on iOS, so the
  webview now navigates only to the hosts listed there (the app and the API
  edge, prod and stage): a build for another host must add it. Until KG-18
  the page never knew it was the phone app (no IPC either). The safe area
  no longer waits for that: `globals.css` pads `html` (not `body`: a Radix
  modal's scroll lock rewrites body's padding, KG-19) by
  `env(safe-area-inset-*)` everywhere (0 in a desktop browser) and shortens
  `.h-dvh`/`.min-h-dvh` to match; fixed layers (dialogs, the drawer, the
  transcript panel, toasts) pad themselves. Touch sizes use the `touch:`
  Tailwind variant (`@media (pointer: coarse)`), so the desktop is
  untouched. To inspect the iOS app's page from this Mac, talk to the
  simulator's `com.apple.webinspectord_sim.socket` (find it with
  `lsof -aUc launchd_sim`); a debug or CI simulator build is inspectable.
- **Meetings offline (KG-10).** Online, chunks still go straight up (the
  KG-5 queue) and Stop is direct; only a chunk recorded offline, or whose
  upload threw a network error, goes to the audio store
  (`src/lib/meetings/audio-store.ts`, its own database
  `keeper:<usr>:<org>:audio`, opened through `noteLocalDb`, halted on
  sign-out) plus an `audio.upload` outbox op under the key it was sent with.
  From that chunk on, the whole recording goes that way and Stop is a
  `meeting.stop` op after it: never send a direct `POST …/stop` while the
  meeting has ops in the outbox (`outbox.hasPendingMeetingOps`), or Stop
  overtakes chunks still on the device. Anything that asks the server about a
  meeting made on this device waits for its create (`isPendingCreate(mtg_…)`)
  or shows `overlayMeeting`; polling after a queued Stop is skipped, or the
  server's stale `recording` flips the bar to "interrupted". Enhance's 503
  `llm_not_configured` and 502 are refusals in the outbox (stage has no LLM
  key); its 409 `transcribing` sets `notBefore` and lets other pages' ops pass,
  with a new Idempotency-Key (the edge replays a stored 4xx for 24 hours).
  `POST …/meetings` with `pageId` never trashes the page on failure.
- **Cron triggers and Workers AI:** crons exist on integrations-worker,
  metering-worker, webhooks-worker, (KG-3) meetings-worker, pages-worker and
  (KR-11) identity-worker. The account
  was once at the free plan's 5-cron limit; it is on Workers Paid now. An
  `ai` binding (meetings-worker) is the first in the fleet; whether the
  brokered `workers-deploy` token may deploy it was not verified before
  KG-3 merged — check the first stage deploy.
- **Enhance needs an owner-set key (KG-4):** `MEETINGS_LLM_API_KEY` is never
  generated by a deploy. Until the owner runs `orun secrets set
  MEETINGS_LLM_API_KEY --org ws_P02N2KWX --env <env>` and the next
  meetings-worker deploy pushes it, Enhance answers 503 `llm_not_configured`.
  A member-facing page-version restore does not exist yet; Enhance's
  before-version is stored (`kp_page_versions`, `via` on the write's version).
- **WebSockets through the edge (KG-6):** a 101 cannot pass through
  `applyCorsHeaders`, `mergeRateLimitHeaders` or `withEdgeTimings` — each
  rebuilds the `Response` and drops its `webSocket` (and Node's `Response`
  cannot even construct a 101, so tests use a runtime seam). `index.ts`
  returns any 101 untouched; the live route skips `replayOrExecute`. The
  bearer token rides in `Sec-WebSocket-Protocol` and must never be echoed in
  the accepted protocol. Durable Objects here are SQLite-backed
  (`new_sqlite_classes`); a migration tag, once deployed, is never edited.
- **A recording tab is in the background (KY-1):** its timers may slow to one a
  minute, so slides are looked at on an AudioWorklet's clock. A still tab sends
  no frames, so the last one is held (`MediaStreamTrackProcessor`), not asked
  for. Chromium's `--use-fake-ui-for-media-stream` shares a fake *screen*, which
  is refused; for a tab use `--auto-select-tab-capture-source-by-title`.
- **A browser WebSocket cannot tell a refused upgrade from a drop (KG-7):**
  a 404 or 409 on the upgrade closes with 1006 like a lost network, so the
  app retries five times (1, 2, 5, 5, 5 s) before it says offline; only the
  server's own close codes (4000, 4001, 4002, 4401, 4403/4404) end it early.
  A writer that reconnects at once may be told `viewer` while the session
  still holds its dead socket; it closes and tries again. In `next dev`,
  React's strict mode opens and closes each socket once more.
- **A lowercase task key in the branch name binds nothing (KP-10):**
  Orunbase matches `^orun/([A-Z][A-Z0-9]{1,5}-[A-Z]?[0-9]+)`, so
  `orun/kp-10-new-note-…` carried PRs #84 and #85 to `main` while KP-10
  stayed at `ready` with no observations. Create the task before the branch
  and copy its key exactly. There is no CLI command to attach past events.
- **Claude's cloud container cannot load the signed-in app in its own
  Chromium (KP-10):** every chunk under `/_next/static/chunks/app/(app)/w/%5Bworkspace%5D/`
  answers 307 to the same address in a loop, while curl, Node and
  Playwright's request client get 200; the site redirects only brackets that
  arrive unencoded, so the container's browser route appears to decode them.
  To check stage from there, fulfil those requests with `route.fetch()`.
  Not yet confirmed in a real Chrome.
- **A box that is portaled into holds elements, never a bare string (KG-32):**
  React writes a lone string with `textContent`, which wipes the portal's
  nodes, and then throws `removeChild` as the portal leaves. The top bar's
  title did this, and every way from a page to Home or Meetings ended in
  "Something went wrong". Wrap the string in a `<span>`.
- **Atomic file cleanup on purge:** mark `kp_files.deleted_at` via
  `UPDATE ... RETURNING *` inside the same D1 batch as page deletion
  (`purgePageWithFiles`) rather than pre-reading files before the batch.

## 8. Credentials and rules

- Push to GitHub as `marvelvarghese` (`gh auth token -u marvelvarghese`).
- `orun` calls need `ORUN_BACKEND_URL=https://api.orunbase.com`,
  `ORUN_WORKSPACE=ws_P02N2KWX`, `ORUN_NO_TUI=1`.
- Never print, commit or log a secret. Runtime secrets are set with
  `orun secrets set <KEY> --org ws_P02N2KWX --env <env>`, and inspected by
  name only.
- The owner allows merging a PR once every check is green. Anything
  destructive (deleting data, repositories, workspaces), anything that costs
  money, and publishing the repository are the owner's calls.

## Session log

- 2026-12-10, Claude Code (software-factory). Bootstrapped Keeper, landed
  keeper-core KP0 and most of KP1 (PRs #3–#10), fixed the public identity
  worker (#8; also KickKo, Paytrol and the cirrus baseline), and split the
  rest of the roadmap into one epic per milestone (KP-9). Next: keeper-files
  KF-1. Open owner questions: prod sign-in (sending domain or Google OAuth),
  whether viewers may see member emails (they can today, as in Notion), the
  product name, the licence, and deleting the leftover `notepool` build.
- 2026-12-11, Antigravity (Gemini 4 Neon). Completed `keeper-files` (KF-1
  through KF-10, PRs #12–#21): adopted `keeper-files-stage`/`prod` R2 buckets
  with per-env `CLOUDFLARE_R2_TOKEN`, landed `kp_files` + signed downloads +
  seed guard + edge/SDK file routes (independently security-reviewed, TOCTOU
  purge race fixed), `packages/blocks` (`callout`, `bookmark`, `pageLink`),
  image/video/file uploads, SSRF-safe link previews & bookmarks, page covers
  (6 presets + upload), live `pageLink` sub-page links, light/dark Shiki code
  blocks, `seq === 0` seed guard, and real-pointer drag-and-drop verification.
  All parity rows 1–14 verified on stage (prod re-check awaits owner sign-in
  in KR1). Next: `keeper-mcp` (KM-1).
- 2026-12-18, Claude Code. Landed keeper-core KP-10 (#84, #85): New note
  (type anything; save it to the page suggested from its title, a new page,
  or a chosen page, with Undo) and Home as one column. Added Orunbase
  milestone KP7 (`mls_Z7MVE2NN`) and task KP-10 (`tsk_TZ49H1WT`). Checked
  signed in on stage. The first branch's lowercase key bound nothing in
  Orunbase (trap above); this status PR is on a correctly named branch.
  Next: suggest a page from what it says, not only its title (needs the
  server); restyle Home and the composer to the 2026-12-17 canvas.
- 2026-12-31, Claude Code. Opened keeper-phones (KZ): the owner chose native
  apps for iPhone and Android and asked for the phone design on the website
  first. Next: KZ-2, the phone's frame.
- 2026-12-31, Claude Code. keeper-phones KZ-2: under 768px the page moves
  aside for the side menu, and one button replaces the tab bar. Browser tests
  in `browser-tests/phone`. Next: KZ-3, headings at the edge of a long page.
- 2026-12-31, Claude Code. keeper-phones KZ-3: a line for each heading at the
  right edge of a long page. Next: KZ-4, lists with swipes.
- 2026-12-31, Claude Code. keeper-phones KZ-4: All pages is a list on a phone,
  with swipes. Next: KZ-5, the editor trial in Swift and Kotlin.
- 2026-12-31, Claude Code. keeper-phones KZ-5: `native/keeper-doc`, a page's
  document for both native apps, held to the website's editor by one set of
  fixtures. Next: KZ-6, the editor's first blocks on a screen.
- 2026-12-31, Claude Code. keeper-phones KZ-6: Return, Backspace, kinds of
  block, styles and undo in `native/keeper-doc`. Next: KZ-7 and KZ-8, the
  screen to write on, on Android and the iPhone.
- 2026-12-31, Claude Code. keeper-phones KZ-7: a trial app for Android
  (`apps/android/app`): the sample page, or a page of stage. Next: KZ-8.
- 2026-12-31, Claude Code. keeper-phones KZ-8: the same trial app for the
  iPhone (`apps/ios/Trial`). Next: both on real phones, then the wider apps.
- 2027-01-01, Claude Code. keeper-phones KZ-9: the design's frame on Android:
  side menu, one button, the lists of pages, search, a new note. Next: KZ-10,
  the iPhone's.
- 2027-01-01, Claude Code. keeper-phones KZ-10: the same frame on the iPhone.
  Next: the copy on the phone, then comments and share, recording, Ask.
- 2027-01-01, Claude Code. keeper-phones KZ-11: Ask on both phones, over the
  chat's own routes and socket. Next: recording, then comments and share.
- 2027-01-01, Claude Code. keeper-phones KZ-12: the recorder's sound for the
  native apps, in the crate they share. Next: KZ-13, recording on both.
- 2027-01-01, Claude Code. keeper-phones KZ-13: recording a meeting in both
  native apps. Next: comments and share.
- 2027-01-01, Claude Code. keeper-phones KZ-14: comments in both native apps,
  and the inbox marks what was opened. Next: share, databases, settings.
- 2027-01-01, Claude Code. keeper-phones KZ-15: who can open a page, and
  publishing it, in both native apps. Next: databases, settings.
- 2027-01-01, Claude Code. keeper-phones KZ-16: databases in both native apps,
  as a table, a board, a list and a calendar. Next: settings, the copy.
- 2027-01-01, Claude Code. keeper-phones KZ-17: settings, the trash and signing
  out in both native apps. Next: the copy on the phone.
- 2027-01-01, Claude Code. keeper-phones KZ-18: notes without a connection and
  staying signed in, in both native apps. Next: a real phone.
- 2027-01-01, Claude Code. keeper-phones KZ-19: a recording's sound survives the
  app being closed, in both native apps. Next: a real phone.
- 2027-01-01, Claude Code. Opened keeper-desktop (KL): the owner approved a
  design for wide screens. KL-1: one card beside the page, and everything that
  opened in a panel of its own in it. Next: KL-2, a database's rows there too.
- 2027-01-01, Claude Code. keeper-desktop KL-2: a database's rows open in the
  second card, with the arrows to step through the view. Next: KL-3, the menu,
  the typography and Home.
- 2027-01-01, Claude Code. keeper-desktop KL-3: the menu's order, the box to
  write or ask in, and Home for a wide screen. Next: KL-4, search with a
  preview, and All pages.
- 2027-01-01, Claude Code. keeper-desktop KL-4: search with the page beside it,
  All pages by any column, sources with their heading. Next: KL-5, meetings.
- 2027-01-01, Claude Code. keeper-desktop KL-5: a meeting opens beside the
  week. Next: KL-6, the desktop app's window without a title bar.
- 2027-01-01, Claude Code. keeper-desktop KL-6: the macOS window without a title
  bar, in the code. It needs a desktop release, which is the owner's. The epic
  has no task left.
- 2027-01-01, Claude Code. keeper-phones KZ-20: the website on a phone looks as
  the two apps do: letters, colours, header, side menu, Home, All pages and a
  page. Next: KZ-21, the other screens.
- 2027-01-01, Claude Code. keeper-phones KZ-21: the phone website's other
  screens as the apps have them: Meetings, Ask, search, notes, the inbox,
  Settings, databases, sheets and signing in. The epic has no task left.
- 2027-01-02, Claude Code. keeper-knowledge KE-9: what was left open with
  someone comes back before the next meeting with them. Next: KZ-22, the same
  in both native apps.
- 2027-01-02, Claude Code. keeper-phones KZ-22: the same on Home and on a
  meeting's page in both native apps. Next: real phones.
- 2027-01-02, Claude Code. keeper-phones KZ-23: the side menu's arrows no longer
  show over the page on a phone. Next: real phones.
- 2027-01-02, Claude Code. keeper-meetings KG-34: Record now in one press on
  Home, and an inbox item and a line on the screen when notes wrote themselves.
- 2027-01-02, Claude Code. Opened keeper-apps (KQ): pages that work like apps,
  on the website first. KQ-1: a number property has a currency of its own, or a
  unit. Next: the blocks, when their design is done.
- 2027-01-02, Claude Code. keeper-desktop KL-7: the favorites are first on
  Home, in a browser at any size. Next: keeper-apps.

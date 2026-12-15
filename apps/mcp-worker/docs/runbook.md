# mcp-worker Runbook

## Health Check
`GET /health` returns `{ ok: true, service: "mcp-worker", environment }`.

## Common Issues
- **401 Unauthorized**: Missing or revoked `kpa_…` token. Verify the connection in Settings → Agents.
- **404 Not Found from tools**: Page does not exist, caller lacks access, or connection is confined to a different root page.
- **Idempotency replay**: Reusing an `idempotencyKey` within 24 hours replays the original tool output without calling `pages-worker`.

## Meeting tools (KG-9)

- `list_meetings {cursor?, limit? (1–50, default 20)}` → meetings the
  connection can see, newest first: title, date, state, `mtg_…`, `pg_…` and
  the page URL, inside `<keeper-meetings … untrusted-content="true">`. A
  confined connection may get fewer than `limit` per page: meetings-worker
  filters each page of the list to the connection's root tree; follow the
  cursor.
- `get_transcript {meetingId, cursor?, limit? (1–500, default 200)}` →
  `[mm:ss] speaker: text` lines inside
  `<keeper-meeting-transcript id="mtg_…" title="…" untrusted-content="true">`.
  Every `keeper-page`, `keeper-meetings` and `keeper-meeting-transcript` tag
  in the text is escaped, and each segment is one line.
- `list_meeting_templates {}` (KG-8) → each template's name, id
  (`builtin:…` or `tpl_…`), whether it is built in, and its instructions,
  inside `<keeper-meeting-templates … untrusted-content="true">` (workspace
  templates are written by admins; the four envelope tags are escaped).
- `enhance_meeting {meetingId, confirm?, templateId?, idempotencyKey}` → the
  run id, its state, its template, blocks written, and the page URL. A
  `templateId` of the wrong shape is refused before any call; 422
  `unknown_template` means it is not in the workspace (deleted?) — call
  `list_meeting_templates`. Errors: 503 `llm_not_configured`
  (no `MEETINGS_LLM_API_KEY` on meetings-worker), 409 `enhanced_notes_edited`
  (call again with `confirm: true` and a new key), 409 `enhance_in_progress`,
  409 `conflict` (still recording/transcribing), 422 `nothing_to_enhance`,
  502 `enhance_failed` (with the run's reason). Errors are never cached by the
  idempotency store.
- Every call goes to `https://meetings.internal` with the member's
  `x-actor-*`, `x-agent-connection-id` and `x-internal-caller: mcp-worker`.
  "Meetings service is not configured" means the `MEETINGS_WORKER` binding is
  missing: check `wrangler deploy --dry-run --env stage` lists it.

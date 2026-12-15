# keeper-meetings (KG) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KG0 — the spec | | |
| KG1 — record, transcribe, enhance on the web | | |
| KG2 — the live transcript | | |
| KG3 — templates and agents | | |
| KG4 — record offline | | |
| KG5 — the desktop app records calls | | |
| KG6 — the phone app | | |
| KG7 — the calendar | | |
| KG8 — ask your meetings | | |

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

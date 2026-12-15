-- 230_meetings_core
-- Meetings foundation: a meeting is a page plus one row, its transcript
-- segments, the audio chunks waiting to be transcribed, and Enhance runs
-- Bounded context: meetings
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- mtg_<32hex>), ISO-8601 TEXT timestamps, every statement re-runnable, no
-- triggers, no cross-context foreign keys. State and type columns carry no
-- CHECK constraint, so a later state needs no table rebuild.

-- One row per meeting.
CREATE TABLE IF NOT EXISTS kg_meetings (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  page_id        TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT 'idle',
  template_id    TEXT,
  started_at     TEXT,
  ended_at       TEXT,
  language       TEXT,
  calendar_event TEXT,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table kg_meetings: Every query must scope by org_id. Access to a meeting is access to its page.
-- column kg_meetings.page_id: The meeting page in kp_pages, an opaque reference with no cross-context FK. One meeting per page.
-- column kg_meetings.state: idle, recording, transcribing, ready or failed.
-- column kg_meetings.language: BCP 47, NULL means detect it from the audio.
-- column kg_meetings.calendar_event: JSON text with the provider, the event id and the attendees, set by the calendar (KG7).
-- column kg_meetings.created_by: Public subject id of the actor (usr_... or a service principal), not a UUID.

-- One meeting per page
CREATE UNIQUE INDEX IF NOT EXISTS kg_meetings_page_uidx
  ON kg_meetings (page_id);

-- The meeting list, newest first
CREATE INDEX IF NOT EXISTS kg_meetings_org_created_idx
  ON kg_meetings (org_id, created_at DESC, id DESC);

-- The transcript, in order. Not written into the page.
CREATE TABLE IF NOT EXISTS kg_transcript_segments (
  meeting_id TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  org_id     TEXT NOT NULL,
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  speaker    TEXT,
  text       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'batch',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (meeting_id, seq)
);

-- column kg_transcript_segments.speaker: A label such as speaker 1, or a name the member set. Never inferred from a voice.
-- column kg_transcript_segments.source: batch, live or device.

-- Audio waiting to be transcribed. The object is deleted from R2 once its
-- segments are stored, and deleted_at says so.
CREATE TABLE IF NOT EXISTS kg_audio_chunks (
  meeting_id  TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  org_id      TEXT NOT NULL,
  r2_key      TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at  TEXT,
  PRIMARY KEY (meeting_id, seq)
);

-- column kg_audio_chunks.r2_key: Object key under meetings/org/meeting/seq.webm. Never shown to a caller.

-- Chunks still holding audio, for the transcription queue and the sweeper
CREATE INDEX IF NOT EXISTS kg_audio_chunks_pending_idx
  ON kg_audio_chunks (meeting_id, deleted_at);

-- One row per Enhance run.
CREATE TABLE IF NOT EXISTS kg_enhance_runs (
  id            TEXT PRIMARY KEY,
  meeting_id    TEXT NOT NULL,
  org_id        TEXT NOT NULL,
  template_id   TEXT,
  state         TEXT NOT NULL DEFAULT 'pending',
  model         TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  page_version  TEXT,
  error         TEXT,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- column kg_enhance_runs.page_version: The page version Enhance wrote, so the member can restore the one before it.

-- The runs of a meeting, newest first
CREATE INDEX IF NOT EXISTS kg_enhance_runs_meeting_created_idx
  ON kg_enhance_runs (meeting_id, created_at DESC);

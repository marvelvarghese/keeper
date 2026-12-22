-- 620_meetings_final_pass
-- Audio kept for telling speakers apart (keeper-transcripts KV-8).
-- Bounded context: meetings
--
-- In a recording of one source only a model can tell speakers apart, and its
-- numbers restart with each request: one request must hear the whole
-- recording. So such a recording's audio is kept past its transcription, until
-- that pass ends, and at most 24 hours after Stop.
--
-- Additive. SQLite has no ADD COLUMN IF NOT EXISTS, so re-run safety comes
-- from the runner ledger, as in 130 and 240.

ALTER TABLE kg_audio_chunks ADD COLUMN final_pass TEXT;

-- column kg_audio_chunks.final_pass: waiting: the audio is kept for the pass, even once deleted_at is set. over: it is to be deleted. NULL: deleted_at alone says whether there is audio.

ALTER TABLE kg_meetings ADD COLUMN final_pass_tries INTEGER NOT NULL DEFAULT 0;

-- column kg_meetings.final_pass_tries: Passes begun. One that dies midway is begun once more, then its audio is given up.

CREATE INDEX IF NOT EXISTS kg_audio_chunks_final_pass_idx
  ON kg_audio_chunks (final_pass, meeting_id) WHERE final_pass IS NOT NULL;

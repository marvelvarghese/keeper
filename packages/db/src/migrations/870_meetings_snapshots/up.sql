-- 870_meetings_snapshots
-- Pictures of what was shown in a shared tab or window while a meeting was
-- recorded (keeper-capture KY-1, design section 1).
-- Bounded context: meetings
--
-- A picture is a file of the meeting page (kp_files): who opens the page opens
-- it, and it is trashed, purged and exported with it. A row here says of which
-- moment it is. A deleted one keeps its row until its file is gone, so that a
-- deletion the first try did not finish is finished by the sweeper.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kg_snapshots (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  meeting_id TEXT NOT NULL,
  file_id    TEXT NOT NULL,
  at_ms      INTEGER NOT NULL,
  hash       TEXT NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

-- table kg_snapshots: Every query must scope by org_id, but the sweeper.
-- column kg_snapshots.file_id: The kp_files row that holds the picture.
-- column kg_snapshots.at_ms: When it came on screen, in milliseconds from the start of the recording, as the transcript counts.
-- column kg_snapshots.hash: Of the picture drawn small and grey, on the device.
-- column kg_snapshots.created_by: Public subject id of whoever recorded.
-- column kg_snapshots.deleted_at: Deleted, and its file still to go.

-- The pictures of a meeting, in order
CREATE INDEX IF NOT EXISTS kg_snapshots_meeting_idx
  ON kg_snapshots (org_id, meeting_id, at_ms);

-- Whether a file is one
CREATE INDEX IF NOT EXISTS kg_snapshots_file_idx
  ON kg_snapshots (file_id);

-- Those whose files are still to go
CREATE INDEX IF NOT EXISTS kg_snapshots_deleted_idx
  ON kg_snapshots (deleted_at) WHERE deleted_at IS NOT NULL;

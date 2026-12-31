-- Update OpenClaw from the console: a box job like the backup jobs
-- (ui/worker/routes/backups.ts, platform-backup-runner). The ask is a row of
-- backup_requests with kind 'update', so one job at a time runs on a box and
-- an update never races a backup. SQLite cannot change a CHECK, so the table
-- is made again with the same columns and every row copied, then renamed.
CREATE TABLE backup_requests_next (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('on', 'off', 'now', 'restore', 'delete', 'export', 'update')),
  point TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  object TEXT
);
INSERT INTO backup_requests_next
  (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object)
  SELECT id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object
    FROM backup_requests;
DROP TABLE backup_requests;
ALTER TABLE backup_requests_next RENAME TO backup_requests;
CREATE INDEX backup_requests_box ON backup_requests (box_id, requested_at);
CREATE INDEX backup_requests_open ON backup_requests (state, requested_at);

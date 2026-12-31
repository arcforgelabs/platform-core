-- Agent import in the console (docs/plans/agent-backup-import.md, "V0 import").
-- An Owner or Admin uploads one stock `openclaw backup create` archive to the
-- export bucket (imports/<box>/<request id>.tar.gz); the backup runner takes
-- it to the box, and the box's agent becomes the archive's agent (Jordan,
-- 17 November 2026: an imported agent lands in its own box).
--
-- kind gains import. state gains uploading: the ask exists while the person's
-- browser sends the parts; it becomes queued only when the upload is whole.
-- report: the import job's result, counts and names only (agent id, plugin
-- and channel names, file counts, a reason when it failed); never a value.
-- SQLite cannot change a CHECK, so the table is made again with its rows.
CREATE TABLE backup_requests_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('on', 'off', 'now', 'restore', 'delete', 'export', 'update', 'import')),
  point TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('uploading', 'queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  object TEXT,
  report TEXT
);
INSERT INTO backup_requests_new
  (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object)
  SELECT id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object
    FROM backup_requests;
DROP TABLE backup_requests;
ALTER TABLE backup_requests_new RENAME TO backup_requests;
CREATE INDEX backup_requests_box ON backup_requests (box_id, requested_at);
CREATE INDEX backup_requests_open ON backup_requests (state, requested_at);

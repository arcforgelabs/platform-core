-- Box backups in the console (platform#1052, docs/plans/agent-backup-import.md).
-- The console records what a person asks; the gateway's backup runner pulls
-- the request through /api/runner/backups and runs the stock OpenClaw backup
-- command on the box. The console never touches a box, storage or a key.
--
-- One request row per ask. kind: on, off, now, restore, delete, export.
-- point: the backup key for restore or delete (none: delete all).
-- object: for a done export, the name of the plain archive in the export
-- bucket (no key, no account secret; the box keys stay on the box).
CREATE TABLE backup_requests (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('on', 'off', 'now', 'restore', 'delete', 'export')),
  point TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  object TEXT
);
CREATE INDEX backup_requests_box ON backup_requests (box_id, requested_at);
CREATE INDEX backup_requests_open ON backup_requests (state, requested_at);
-- What the runner last saw on each box: schedule on or off, and the
-- backups in its storage folder, newest first (JSON list of {id, at, kind}).
CREATE TABLE box_backups (
  box_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('on', 'off')),
  points TEXT NOT NULL,
  reported_at INTEGER NOT NULL
);

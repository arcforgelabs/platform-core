-- Support is a fixed short box job. Preserve all existing requests and reports.
CREATE TABLE backup_requests_support (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('on', 'off', 'now', 'restore', 'delete', 'export', 'update', 'import', 'support')),
  point TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('uploading', 'queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  object TEXT,
  report TEXT
);
INSERT INTO backup_requests_support
  (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object, report)
  SELECT id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object, report
    FROM backup_requests;
DROP TABLE backup_requests;
ALTER TABLE backup_requests_support RENAME TO backup_requests;
CREATE INDEX backup_requests_box ON backup_requests (box_id, requested_at);
CREATE INDEX backup_requests_open ON backup_requests (state, requested_at);

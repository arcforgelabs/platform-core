CREATE TABLE box_archives (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES checkout_orders(id),
  requested_by TEXT NOT NULL,
  requested_at BIGINT NOT NULL,
  state TEXT NOT NULL DEFAULT 'requested'
    CHECK (state IN ('requested', 'verified', 'archived', 'restoring', 'restored', 'cancelled')),
  backup_key TEXT,
  backup_sha256 TEXT,
  source_server_id TEXT,
  restore_requested_by TEXT,
  restore_requested_at BIGINT,
  retry_at BIGINT,
  retry_by TEXT,
  cancel_by TEXT,
  blocked_at BIGINT,
  CHECK ((state IN ('requested', 'cancelled') AND backup_key IS NULL AND backup_sha256 IS NULL AND source_server_id IS NULL)
      OR (state <> 'requested' AND backup_key IS NOT NULL AND backup_sha256 IS NOT NULL AND source_server_id IS NOT NULL)),
  CHECK ((restore_requested_by IS NULL) = (restore_requested_at IS NULL)),
  CHECK ((retry_by IS NULL) = (retry_at IS NULL)),
  CHECK (state NOT IN ('restoring', 'restored') OR restore_requested_at IS NOT NULL)
);
CREATE UNIQUE INDEX box_archives_open ON box_archives (box_id) WHERE state NOT IN ('restored', 'cancelled');
CREATE INDEX box_archives_queue ON box_archives (state, requested_at);

CREATE TRIGGER archive_blocks_removal BEFORE INSERT ON box_removals
WHEN EXISTS (SELECT 1 FROM box_archives WHERE box_id = NEW.box_id AND state NOT IN ('restored', 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'box lifecycle conflict');
END;
CREATE TRIGGER archive_blocks_resize BEFORE INSERT ON box_resizes
WHEN EXISTS (SELECT 1 FROM box_archives WHERE box_id = NEW.box_id AND state NOT IN ('restored', 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'box lifecycle conflict');
END;
CREATE TRIGGER lifecycle_blocks_archive BEFORE INSERT ON box_archives
WHEN NEW.state NOT IN ('restored', 'cancelled')
  AND (EXISTS (SELECT 1 FROM box_removals WHERE box_id = NEW.box_id)
       OR EXISTS (SELECT 1 FROM box_resizes WHERE box_id = NEW.box_id AND state <> 'resized'))
BEGIN
  SELECT RAISE(ABORT, 'box lifecycle conflict');
END;

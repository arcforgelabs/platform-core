-- Connect a computer to an agent box (stock OpenClaw node pairing). The
-- console records each device ask as a box job, so it never races a backup
-- or an update on the same box (routes/devices.ts, platform-backup-runner).
--
-- kind gains:
--   devices         read the box's pending requests and paired devices
--   device-auto     an Owner or Admin connects their own computer: for 10
--                   minutes from point (a time in ms), approve the one new
--                   node request on the box; two or more wait for approval
--   device-approve  approve one pending request (point = the request id)
--   device-refuse   refuse one pending request (point = the request id)
--   device-remove   remove one paired computer (point = the device id)
-- report: for devices and device-auto, the list the box gave (names, systems, ids and times;
-- never a token or a key). SQLite cannot change a CHECK, so the table is
-- made again with its rows.
CREATE TABLE backup_requests_devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('on', 'off', 'now', 'restore', 'delete', 'export', 'update', 'import', 'support',
                                     'devices', 'device-auto', 'device-approve', 'device-refuse', 'device-remove')),
  point TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('uploading', 'queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  object TEXT,
  report TEXT
);
INSERT INTO backup_requests_devices
  (id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object, report)
  SELECT id, account_id, box_id, kind, point, state, requested_by, requested_at, updated_at, object, report
    FROM backup_requests;
DROP TABLE backup_requests;
ALTER TABLE backup_requests_devices RENAME TO backup_requests;
CREATE INDEX backup_requests_box ON backup_requests (box_id, requested_at);
CREATE INDEX backup_requests_open ON backup_requests (state, requested_at);

-- A computer an Owner or Admin refused stays refused on that box (Jordan,
-- 24 November 2026: no repeat requests after a no). The box request names
-- only the computer's device id (the hash of its key), so the refusal is
-- kept by that id. The console hides its new requests, and the device jobs
-- refuse them on the box. An Owner or Admin can take a refusal back.
CREATE TABLE box_device_refusals (
  box_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  refused_by TEXT NOT NULL,
  refused_at INTEGER NOT NULL,
  PRIMARY KEY (box_id, device_id)
);

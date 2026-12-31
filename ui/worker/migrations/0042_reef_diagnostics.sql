CREATE TABLE rpc_grants (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK(action = 'support.channels.status'),
  approved_by TEXT NOT NULL,
  starts_ms BIGINT NOT NULL,
  ends_ms BIGINT NOT NULL,
  ended_ms BIGINT,
  PRIMARY KEY (account_id, box_id, action),
  CHECK (ends_ms > starts_ms AND ends_ms - starts_ms <= 604800000)
);
CREATE TABLE rpc_jobs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action = 'support.channels.status'),
  grant_id TEXT NOT NULL,
  staff_subject TEXT NOT NULL,
  issued_ms BIGINT NOT NULL,
  expires_ms BIGINT NOT NULL,
  claimed_ms BIGINT,
  result TEXT CHECK(result IN ('connected','disconnected','unknown')),
  checked_ms BIGINT,
  CHECK (expires_ms > issued_ms AND expires_ms - issued_ms <= 60000)
);
CREATE INDEX rpc_jobs_pending ON rpc_jobs (box_id, claimed_ms, expires_ms);
CREATE TABLE rpc_events (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('claimed','checked','withheld')),
  at_ms BIGINT NOT NULL,
  PRIMARY KEY (job_id,outcome)
);

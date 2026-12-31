-- Access registers this definition with the matched PG 24 policy.
-- A revision fences an entire serializable billing operation per account.
CREATE TABLE billing_heads (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL
);
CREATE TABLE billing_records (
  account_id TEXT NOT NULL REFERENCES billing_heads(account_id),
  record_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(account_id, record_key),
  UNIQUE(record_key)
);
-- A provider event is global in a mode, even across organisations.
-- Only rated amounts, never raw prompts or card details.
CREATE TABLE billing_usage (
  account_id TEXT NOT NULL,
  event_id TEXT PRIMARY KEY NOT NULL,
  service_day TEXT NOT NULL,
  service TEXT NOT NULL CHECK(service IN ('tokens','backups')),
  amount_minor BIGINT NOT NULL,
  units BIGINT NOT NULL,
  pending INTEGER NOT NULL CHECK(pending IN (0,1))
);
CREATE INDEX billing_service_day ON billing_usage(account_id,service_day);

-- Use sent to Metronome, one row per event (credits design, step 4). A row is
-- written before the event is sent, so the credit check counts it at once
-- and a retry sends the same transaction ID (Metronome drops repeats).
CREATE TABLE credit_usage (
  transaction_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  -- The cost against the credit, GST excluded, as the commit is.
  cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX credit_usage_account ON credit_usage(account_id);

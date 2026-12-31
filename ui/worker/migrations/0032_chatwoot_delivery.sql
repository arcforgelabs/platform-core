-- Native messages remain durable before the first delivery attempt.
-- An attempted message is reconciled by source_id instead of being posted again.
CREATE TABLE support_chatwoot_delivery (
  message_id INTEGER PRIMARY KEY REFERENCES support_messages (id),
  source_id TEXT NOT NULL UNIQUE,
  attempted_at INTEGER,
  remote_message_id INTEGER,
  check_at INTEGER NOT NULL DEFAULT 0
);

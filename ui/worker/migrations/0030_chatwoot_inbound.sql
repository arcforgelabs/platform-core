-- Keep only the remote conversation reference. Each signal marks the
-- conversation dirty, including a signal received while a reader holds a lease.
CREATE TABLE support_chatwoot_inbound (
  account_id INTEGER NOT NULL,
  inbox_id INTEGER NOT NULL,
  conversation_id INTEGER NOT NULL,
  revision TEXT NOT NULL,
  available_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  PRIMARY KEY (account_id, inbox_id, conversation_id)
);
CREATE INDEX support_chatwoot_inbound_ready
  ON support_chatwoot_inbound (available_at, lease_until);

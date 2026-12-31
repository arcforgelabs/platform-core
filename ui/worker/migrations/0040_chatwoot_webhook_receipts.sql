CREATE TABLE support_chatwoot_webhook_receipts (
  receipt TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX support_chatwoot_webhook_receipts_expiry
  ON support_chatwoot_webhook_receipts (expires_at);

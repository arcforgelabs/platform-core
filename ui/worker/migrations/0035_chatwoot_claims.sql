CREATE TABLE support_chatwoot_claims (
  account_id INTEGER NOT NULL,
  inbox_id INTEGER NOT NULL,
  conversation_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  code_digest TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  claimed_ticket_id TEXT,
  PRIMARY KEY (account_id, conversation_id)
);

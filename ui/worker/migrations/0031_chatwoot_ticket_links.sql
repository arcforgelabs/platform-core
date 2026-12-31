CREATE TABLE support_chatwoot_links (
  ticket_id TEXT PRIMARY KEY REFERENCES support_tickets (id),
  account_id INTEGER NOT NULL,
  inbox_id INTEGER NOT NULL,
  conversation_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  remote_updated_at REAL,
  applied_revision TEXT,
  UNIQUE (account_id, conversation_id)
);
ALTER TABLE support_messages ADD COLUMN chatwoot_message_id INTEGER;
ALTER TABLE support_messages ADD COLUMN chatwoot_seen_revision TEXT;
CREATE UNIQUE INDEX support_messages_chatwoot_id
  ON support_messages (ticket_id, chatwoot_message_id);

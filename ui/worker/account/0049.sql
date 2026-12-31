-- Register with PG 25 after earlier slots.
ALTER TABLE support_tickets ADD COLUMN creation_key TEXT;
ALTER TABLE support_tickets ADD COLUMN creation_digest TEXT;
CREATE UNIQUE INDEX support_ticket_create_retry ON support_tickets (account_id, opened_by, creation_key);
ALTER TABLE support_messages ADD COLUMN notice_published_at BIGINT;
ALTER TABLE support_messages ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX support_messages_retry ON support_messages (ticket_id, author_uid, request_id);
CREATE TABLE notice_preferences (
  account_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('agent.ready','backup.failed','billing','support.reply','incident')),
  channel TEXT NOT NULL CHECK (channel IN ('email','inbox')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  revision TEXT NOT NULL,
  PRIMARY KEY (account_id,recipient_id,category,channel)
);
CREATE TABLE notice_delivery (
  account_id TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  category TEXT NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','sending','sent','dead','suppressed','uncertain')),
  entry_json TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (account_id,delivery_key)
);
CREATE INDEX notice_delivery_queue ON notice_delivery (state,updated_at,delivery_key);

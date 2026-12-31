CREATE TABLE support_chatwoot_provision (
  ticket_id TEXT PRIMARY KEY REFERENCES support_tickets (id),
  ticket_ref TEXT NOT NULL UNIQUE,
  contact_id INTEGER,
  attempted_at INTEGER,
  check_at INTEGER NOT NULL
);
CREATE INDEX support_chatwoot_provision_ready ON support_chatwoot_provision (check_at, ticket_id);

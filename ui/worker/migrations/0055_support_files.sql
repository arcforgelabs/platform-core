-- One PDF or text file on a customer's reply (#2397). Details only: the bytes
-- go from the Worker to Chatwoot and are never written here. A row with no
-- message_id is an upload that Chatwoot has not confirmed.
CREATE TABLE support_files (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  message_id INTEGER UNIQUE REFERENCES support_messages (id) ON DELETE CASCADE,
  author_uid TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('application/pdf', 'text/plain')),
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  scan_engine TEXT NOT NULL,
  source_id TEXT NOT NULL UNIQUE,
  attempted_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (ticket_id, author_uid, request_id)
);

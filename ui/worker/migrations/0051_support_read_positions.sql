CREATE TABLE support_read_positions (
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  viewer TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  unread INTEGER NOT NULL CHECK (unread IN (0,1)),
  PRIMARY KEY (ticket_id, viewer)
);

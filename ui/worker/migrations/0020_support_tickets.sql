-- Support tickets (Jordan, 24 Nov 2026): a customer, or an agent on their
-- box, opens a ticket for one account; Arc Forge staff answer it from the
-- Staff page. The console keeps the tickets; a support desk bridge can come
-- later. worker/support-tickets.ts reads and writes these tables.
CREATE TABLE support_tickets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  -- The box the ticket is for, or NULL for the whole account. An Owner,
  -- an Admin or staff can change it.
  box_id TEXT,
  -- The box whose agent opened the ticket, or NULL when a person opened it
  -- in the console. It never changes: agent ticket access reads both.
  origin_box TEXT,
  title TEXT NOT NULL,
  -- open: Arc Forge acts next. waiting: the customer acts next. closed.
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'waiting', 'closed')),
  -- A person's ID, or 'agent:<box ID>' for a ticket an agent opened.
  opened_by TEXT NOT NULL,
  opened_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('console', 'agent')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX support_tickets_account ON support_tickets (account_id, updated_at);
CREATE INDEX support_tickets_state ON support_tickets (state, updated_at);
CREATE INDEX support_tickets_box ON support_tickets (box_id);
CREATE INDEX support_tickets_origin ON support_tickets (origin_box);

CREATE TABLE support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL REFERENCES support_tickets (id),
  author_uid TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('customer', 'staff', 'agent')),
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX support_messages_ticket ON support_messages (ticket_id, id);

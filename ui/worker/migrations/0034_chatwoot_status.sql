-- Set only by Platform writes. Chatwoot webhook reconciliation never
-- marks a local state revision for delivery back to the desk.
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_revision TEXT;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_check_at INTEGER;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_lease TEXT;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_lease_until INTEGER;
CREATE INDEX support_tickets_chatwoot_status_ready
  ON support_tickets (chatwoot_status_check_at)
  WHERE chatwoot_status_revision IS NOT NULL;

ALTER TABLE support_chatwoot_links ADD COLUMN remote_status_updated_at REAL;
UPDATE support_chatwoot_links SET remote_status_updated_at = remote_updated_at;

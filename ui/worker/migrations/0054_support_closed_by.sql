ALTER TABLE support_tickets ADD COLUMN closed_by_uid TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_by_name TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_by_kind TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_at INTEGER;

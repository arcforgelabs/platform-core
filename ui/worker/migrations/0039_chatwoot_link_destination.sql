ALTER TABLE support_chatwoot_links ADD COLUMN destination_proof TEXT;
ALTER TABLE support_chatwoot_links ADD COLUMN destination_blocked INTEGER NOT NULL DEFAULT 0;

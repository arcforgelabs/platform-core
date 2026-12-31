ALTER TABLE support_chatwoot_links ADD COLUMN reconcile_after INTEGER NOT NULL DEFAULT 0;
CREATE INDEX support_chatwoot_links_reconcile
  ON support_chatwoot_links (account_id, reconcile_after, inbox_id, conversation_id);

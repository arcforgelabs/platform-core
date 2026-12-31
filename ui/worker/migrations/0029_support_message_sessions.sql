-- Agent messages can identify the original transcript even when its key is reused.
ALTER TABLE support_messages ADD COLUMN origin_session_key TEXT;
ALTER TABLE support_messages ADD COLUMN origin_session_id TEXT;
ALTER TABLE support_messages ADD COLUMN origin_session_revision TEXT;

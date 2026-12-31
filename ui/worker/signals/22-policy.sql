-- Apply after 0046.sql as console_owner in PG migration 22.
-- Recipient identity is unavailable to app_account(). No direct app access.
ALTER TABLE signal_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_streams FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON signal_streams TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON signal_streams TO console_system;
ALTER TABLE signal_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON signal_receipts TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON signal_receipts TO console_system;

-- The route binds the verified recipient. PG independently enforces the account.
ALTER TABLE notice_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY account_rows ON notice_preferences TO console_app USING (account_id = app_account()) WITH CHECK (account_id = app_account());
GRANT SELECT, INSERT, UPDATE ON notice_preferences TO console_app;
CREATE POLICY system_all ON notice_preferences TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON notice_preferences TO console_system;
ALTER TABLE notice_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON notice_delivery TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON notice_delivery TO console_system;

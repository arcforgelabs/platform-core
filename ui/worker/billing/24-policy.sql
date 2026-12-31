-- Applied under console_owner after the common 0048 definition.
-- Billing service only. A console account session alone has no financial authority.
ALTER TABLE billing_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON billing_heads TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON billing_heads TO console_system;
ALTER TABLE billing_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_records FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON billing_records TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON billing_records TO console_system;
ALTER TABLE billing_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON billing_usage TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON billing_usage TO console_system;
-- After billing.manage, the account route may aggregate only its own costs.
CREATE POLICY account_read ON billing_usage FOR SELECT TO console_app USING (account_id = app_account());
GRANT SELECT (account_id, service_day, service, amount_minor, units, pending) ON billing_usage TO console_app;

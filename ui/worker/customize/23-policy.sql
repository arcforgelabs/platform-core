-- Access handoff for Postgres 23. Apply after the schema, as console_owner.
-- The current app scope lacks actor identity. No console_app grant until
-- Access can enforce actor and generation as well as account and computer.
ALTER TABLE customize_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE customize_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY customize_transition ON customize_operations TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE (stage, receipt) ON customize_operations TO console_system;

ALTER TABLE customize_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE customize_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY customize_history ON customize_versions TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT ON customize_versions TO console_system;

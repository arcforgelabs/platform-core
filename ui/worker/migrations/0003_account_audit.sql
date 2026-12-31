-- Who changed what in a customer account (platform#821, Part 2). One row per
-- change the console makes. Rows hold IDs and the target, never a secret.
CREATE TABLE account_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX account_audit_by_account ON account_audit (account_id, at);

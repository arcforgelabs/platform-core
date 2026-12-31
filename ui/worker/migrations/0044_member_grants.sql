CREATE TABLE member_grants (
  account_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  revision TEXT NOT NULL CHECK (revision <> ''),
  previous_revision TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  organisation_role TEXT NOT NULL CHECK (organisation_role IN ('admin','member')),
  assignment TEXT,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, member_id, revision),
  UNIQUE (account_id, member_id, previous_revision),
  CHECK (actor_id <> member_id AND revision <> previous_revision)
);

-- Proposal for Access slots 0047/23. Not an installed migration.
CREATE TABLE customize_operations (
  account_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  gateway_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  agent_id TEXT NOT NULL,
  upstream_agent_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('queued','claimed','dispatched','applied','cancelled','superseded')),
  receipt TEXT,
  PRIMARY KEY (account_id, actor_id, operation_id),
  CHECK ((stage = 'applied') = (receipt IS NOT NULL))
);
CREATE UNIQUE INDEX customize_pending_target ON customize_operations
  (account_id, computer_id, gateway_id, generation, agent_id)
  WHERE stage IN ('queued','claimed','dispatched');

CREATE TABLE customize_versions (
  account_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  computer_id TEXT NOT NULL,
  gateway_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  agent_id TEXT NOT NULL,
  upstream_agent_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('template','workshop')),
  document_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  profile_revision TEXT NOT NULL,
  digest TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (account_id, actor_id, computer_id, gateway_id, generation, agent_id, upstream_agent_id, kind, document_id, version),
  UNIQUE (account_id, actor_id, computer_id, gateway_id, generation, agent_id, upstream_agent_id, kind, document_id, profile_revision, digest)
);

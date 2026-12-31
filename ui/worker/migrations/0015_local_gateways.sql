-- Local gateways are not managed boxes and never enter the fleet catalogue.
CREATE TABLE local_gateway_pairings (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE local_gateways (
  id TEXT PRIMARY KEY REFERENCES local_gateway_pairings (id),
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  connector_key TEXT NOT NULL,
  paired_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE UNIQUE INDEX local_gateways_active_key
  ON local_gateways (connector_key) WHERE revoked_at IS NULL;
CREATE INDEX local_gateways_account ON local_gateways (account_id, revoked_at);

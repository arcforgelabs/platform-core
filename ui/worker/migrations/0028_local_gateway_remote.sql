ALTER TABLE local_gateways ADD COLUMN remote_owner TEXT;
ALTER TABLE local_gateways ADD COLUMN remote_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE local_gateways ADD COLUMN remote_changed_at INTEGER;
ALTER TABLE local_gateways ADD COLUMN rpc_seen_at INTEGER;
ALTER TABLE local_gateways ADD COLUMN tunnel_seen_at INTEGER;
ALTER TABLE local_gateways ADD COLUMN remote_seen_at INTEGER;

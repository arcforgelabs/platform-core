import { installation } from '../installation'
// Postgres migrations, numbered, applied in order by pg/setup and kept in
// console_meta.schema_version. Each one names the D1 migrations
// (ui/worker/migrations) it carries over: a D1 migration without a Postgres
// one fails migrations.test.ts.
//
// A migration lands in the same PR as its D1 one. The new Worker runs
// before console-pg-setup applies it, so a migration only adds (a table, a
// column with a default, an index); a removal waits for a later PR.
//
// The nightly copies (pg/backup.ts) restore into a newer schema only when
// each later column has a default or allows NULL, and each later table
// starts empty. A migration that renames or removes a column, or fills a
// new column from other data, breaks the older copies (refused, or
// restored with the default instead of the computed value). Prefer
// add-only migrations; after one that is not, take a fresh copy at once
// (the nightly job, or console-pg-backups to see it) and a restore test.
// Each new table also needs its grants to console_app and console_system.
import base from './schema'

export type Migration = { version: number; d1: string[]; sql: string }

const range = (from: number, to: number, skip: number[] = []) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((n) => !skip.includes(n))
    .map((n) => String(n).padStart(4, '0'))

export const migrations: Migration[] = [
  // D1 has no 0019.
  { version: 1, d1: range(1, 25, [19]), sql: base },
  {
    version: 2,
    d1: ['0026'],
    sql: `
CREATE TABLE staff_box_build_requests (
  id TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL,
  recipient TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_at BIGINT NOT NULL
);
CREATE INDEX staff_box_build_requests_recent ON staff_box_build_requests (requested_at, id);
CREATE TABLE staff_box_build_results (
  request_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_box_build_requests(id),
  box_id TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('building', 'needs_attention', 'ready'))
);
ALTER TABLE staff_box_build_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_box_build_results FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON staff_box_build_results USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE (status) ON staff_box_build_results TO console_system;
ALTER TABLE staff_box_build_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_box_build_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON staff_box_build_requests USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT ON staff_box_build_requests TO console_system;
`,
  },
  {
    version: 3,
    d1: ['0027'],
    sql: `
CREATE TABLE box_archives (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES checkout_orders(id),
  requested_by TEXT NOT NULL,
  requested_at BIGINT NOT NULL,
  state TEXT NOT NULL DEFAULT 'requested'
    CHECK (state IN ('requested', 'verified', 'archived', 'restoring', 'restored', 'cancelled')),
  backup_key TEXT,
  backup_sha256 TEXT,
  source_server_id TEXT,
  restore_requested_by TEXT,
  restore_requested_at BIGINT,
  retry_at BIGINT,
  retry_by TEXT,
  cancel_by TEXT,
  blocked_at BIGINT,
  CHECK ((state IN ('requested', 'cancelled') AND backup_key IS NULL AND backup_sha256 IS NULL AND source_server_id IS NULL)
      OR (state <> 'requested' AND backup_key IS NOT NULL AND backup_sha256 IS NOT NULL AND source_server_id IS NOT NULL)),
  CHECK ((restore_requested_by IS NULL) = (restore_requested_at IS NULL)),
  CHECK ((retry_by IS NULL) = (retry_at IS NULL)),
  CHECK (state NOT IN ('restoring', 'restored') OR restore_requested_at IS NOT NULL)
);
CREATE UNIQUE INDEX box_archives_open ON box_archives (box_id) WHERE state NOT IN ('restored', 'cancelled');
CREATE INDEX box_archives_queue ON box_archives (state, requested_at);
-- The three account routes must serialize even when two tabs submit at once.
CREATE FUNCTION lock_box_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.box_id, 0));
  IF TG_TABLE_NAME = 'box_archives' THEN
    IF NEW.state NOT IN ('restored', 'cancelled') AND (
      EXISTS (SELECT 1 FROM box_removals WHERE box_id = NEW.box_id) OR
      EXISTS (SELECT 1 FROM box_resizes WHERE box_id = NEW.box_id AND state <> 'resized')
    ) THEN
      RAISE EXCEPTION 'box lifecycle conflict';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM box_archives WHERE box_id = NEW.box_id AND state NOT IN ('restored', 'cancelled')) THEN
    RAISE EXCEPTION 'box lifecycle conflict';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER archive_blocks_removal BEFORE INSERT ON box_removals
  FOR EACH ROW EXECUTE FUNCTION lock_box_lifecycle();
CREATE TRIGGER archive_blocks_resize BEFORE INSERT ON box_resizes
  FOR EACH ROW EXECUTE FUNCTION lock_box_lifecycle();
CREATE TRIGGER lifecycle_blocks_archive BEFORE INSERT ON box_archives
  FOR EACH ROW EXECUTE FUNCTION lock_box_lifecycle();
ALTER TABLE box_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE box_archives FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON box_archives TO console_system USING (app_system()) WITH CHECK (app_system());
CREATE POLICY account_read ON box_archives FOR SELECT TO console_app USING (account_id = app_account());
CREATE POLICY account_ask ON box_archives FOR INSERT TO console_app
  WITH CHECK (account_id = app_account() AND box_id = ANY (app_boxes()));
CREATE POLICY account_followup ON box_archives FOR UPDATE TO console_app
  USING (account_id = app_account() AND box_id = ANY (app_boxes()) AND state NOT IN ('restored', 'cancelled'))
  WITH CHECK (account_id = app_account() AND box_id = ANY (app_boxes()) AND state NOT IN ('restored', 'cancelled'));
GRANT SELECT, INSERT, UPDATE ON box_archives TO console_system;
GRANT SELECT, INSERT (id, account_id, box_id, order_id, requested_by, requested_at),
  UPDATE (restore_requested_by, restore_requested_at, retry_at, retry_by, cancel_by) ON box_archives TO console_app;
`,
  },
  {
    version: 4,
    d1: ['0028'],
    sql: `
ALTER TABLE local_gateways ADD COLUMN remote_owner TEXT;
ALTER TABLE local_gateways ADD COLUMN remote_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE local_gateways ADD COLUMN remote_changed_at BIGINT;
ALTER TABLE local_gateways ADD COLUMN rpc_seen_at BIGINT;
ALTER TABLE local_gateways ADD COLUMN tunnel_seen_at BIGINT;
ALTER TABLE local_gateways ADD COLUMN remote_seen_at BIGINT;
`,
  },
  {
    version: 5,
    d1: ['0029'],
    sql: `
ALTER TABLE support_messages ADD COLUMN origin_session_key TEXT;
ALTER TABLE support_messages ADD COLUMN origin_session_id TEXT;
ALTER TABLE support_messages ADD COLUMN origin_session_revision TEXT;
`,
  },
  {
    version: 6,
    d1: ['0030'],
    sql: `
CREATE TABLE support_chatwoot_inbound (
  account_id BIGINT NOT NULL,
  inbox_id BIGINT NOT NULL,
  conversation_id BIGINT NOT NULL,
  revision TEXT NOT NULL,
  available_at BIGINT NOT NULL,
  lease_token TEXT,
  lease_until BIGINT,
  PRIMARY KEY (account_id, inbox_id, conversation_id)
);
CREATE INDEX support_chatwoot_inbound_ready
  ON support_chatwoot_inbound (available_at, lease_until);
ALTER TABLE support_chatwoot_inbound ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_inbound FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_inbound TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_inbound TO console_system;
`,
  },
  {
    version: 7,
    d1: ['0031'],
    sql: `
CREATE TABLE support_chatwoot_links (
  ticket_id TEXT PRIMARY KEY REFERENCES support_tickets (id),
  account_id BIGINT NOT NULL,
  inbox_id BIGINT NOT NULL,
  conversation_id BIGINT NOT NULL,
  contact_id BIGINT NOT NULL,
  remote_updated_at DOUBLE PRECISION,
  applied_revision TEXT,
  UNIQUE (account_id, conversation_id)
);
ALTER TABLE support_messages ADD COLUMN chatwoot_message_id BIGINT;
ALTER TABLE support_messages ADD COLUMN chatwoot_seen_revision TEXT;
CREATE UNIQUE INDEX support_messages_chatwoot_id
  ON support_messages (ticket_id, chatwoot_message_id);
ALTER TABLE support_chatwoot_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_links FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_links TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_links TO console_system;
`,
  },
  {
    version: 8,
    d1: ['0032'],
    sql: `
CREATE TABLE support_chatwoot_delivery (
  message_id BIGINT PRIMARY KEY REFERENCES support_messages (id),
  source_id TEXT NOT NULL UNIQUE,
  attempted_at BIGINT,
  remote_message_id BIGINT,
  check_at BIGINT NOT NULL DEFAULT 0
);
ALTER TABLE support_chatwoot_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_delivery TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_delivery TO console_system;
`,
  },
  {
    version: 9,
    d1: ['0033'],
    sql: `
CREATE TABLE support_chatwoot_provision (
  ticket_id TEXT PRIMARY KEY REFERENCES support_tickets (id),
  ticket_ref TEXT NOT NULL UNIQUE,
  contact_id BIGINT,
  attempted_at BIGINT,
  check_at BIGINT NOT NULL
);
CREATE INDEX support_chatwoot_provision_ready ON support_chatwoot_provision (check_at, ticket_id);
ALTER TABLE support_chatwoot_provision ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_provision FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_provision TO console_system
  USING (app_system()) WITH CHECK (app_system());
CREATE POLICY account_enqueue ON support_chatwoot_provision FOR INSERT TO console_app
  WITH CHECK (EXISTS (SELECT 1 FROM support_tickets t WHERE t.id = ticket_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_provision TO console_system;
GRANT INSERT (ticket_id, ticket_ref, check_at) ON support_chatwoot_provision TO console_app;
`,
  },
  {
    version: 10,
    d1: ['0034'],
    sql: `
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_revision TEXT;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_check_at BIGINT;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_lease TEXT;
ALTER TABLE support_tickets ADD COLUMN chatwoot_status_lease_until BIGINT;
CREATE INDEX support_tickets_chatwoot_status_ready
  ON support_tickets (chatwoot_status_check_at)
  WHERE chatwoot_status_revision IS NOT NULL;

ALTER TABLE support_chatwoot_links ADD COLUMN remote_status_updated_at DOUBLE PRECISION;
UPDATE support_chatwoot_links SET remote_status_updated_at = remote_updated_at;
`,
  },
  {
    version: 11,
    d1: ['0035'],
    sql: `
CREATE TABLE support_chatwoot_claims (
  account_id BIGINT NOT NULL,
  inbox_id BIGINT NOT NULL,
  conversation_id BIGINT NOT NULL,
  contact_id BIGINT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  code_digest TEXT NOT NULL UNIQUE,
  expires_at BIGINT NOT NULL,
  claimed_ticket_id TEXT,
  PRIMARY KEY (account_id, conversation_id)
);
ALTER TABLE support_chatwoot_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_claims TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_claims TO console_system;
`,
  },
  {
    version: 12,
    d1: ['0036'],
    sql: `
CREATE INDEX support_messages_ticket_time ON support_messages (ticket_id, at, id);
`,
  },
  {
    version: 13,
    d1: ['0037'],
    sql: `
ALTER TABLE support_chatwoot_links ADD COLUMN reconcile_after BIGINT NOT NULL DEFAULT 0;
CREATE INDEX support_chatwoot_links_reconcile
  ON support_chatwoot_links (account_id, reconcile_after, inbox_id, conversation_id);
`,
  },
  {
    version: 14,
    d1: ['0038'],
    sql: `
ALTER TABLE support_chatwoot_claims ADD COLUMN address_proof TEXT;
`,
  },
  {
    version: 15,
    d1: ['0039'],
    sql: `
ALTER TABLE support_chatwoot_links ADD COLUMN destination_proof TEXT;
ALTER TABLE support_chatwoot_links ADD COLUMN destination_blocked BIGINT NOT NULL DEFAULT 0;
`,
  },
  {
    version: 16,
    d1: ['0040'],
    sql: `
CREATE TABLE support_chatwoot_webhook_receipts (
  receipt TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX support_chatwoot_webhook_receipts_expiry
  ON support_chatwoot_webhook_receipts (expires_at);
ALTER TABLE support_chatwoot_webhook_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_chatwoot_webhook_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_chatwoot_webhook_receipts TO console_system
  USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_chatwoot_webhook_receipts TO console_system;
`,
  },
  {
    version: 17,
    d1: ['0041'],
    sql: `
ALTER TABLE support_tickets ADD COLUMN request_channel TEXT
  CHECK (request_channel IN ('email', 'sms'));

UPDATE support_tickets
   SET request_channel = claims.channel
  FROM support_chatwoot_claims AS claims
 WHERE support_tickets.id = claims.claimed_ticket_id
   AND support_tickets.source = 'console';
`,
  },
  {
    version: 18,
    d1: ['0042'],
    sql: `
CREATE TABLE rpc_grants (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK(action = 'support.channels.status'),
  approved_by TEXT NOT NULL,
  starts_ms BIGINT NOT NULL,
  ends_ms BIGINT NOT NULL,
  ended_ms BIGINT,
  PRIMARY KEY (account_id, box_id, action),
  CHECK (ends_ms > starts_ms AND ends_ms - starts_ms <= 604800000)
);
CREATE TABLE rpc_jobs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action = 'support.channels.status'),
  grant_id TEXT NOT NULL,
  staff_subject TEXT NOT NULL,
  issued_ms BIGINT NOT NULL,
  expires_ms BIGINT NOT NULL,
  claimed_ms BIGINT,
  result TEXT CHECK(result IN ('connected','disconnected','unknown')),
  checked_ms BIGINT,
  CHECK (expires_ms > issued_ms AND expires_ms - issued_ms <= 60000)
);
CREATE INDEX rpc_jobs_pending ON rpc_jobs (box_id, claimed_ms, expires_ms);
CREATE TABLE rpc_events (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('claimed','checked','withheld')),
  at_ms BIGINT NOT NULL,
  PRIMARY KEY (job_id,outcome)
);
ALTER TABLE rpc_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE rpc_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON rpc_grants TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON rpc_grants TO console_system;
CREATE POLICY account_grant ON rpc_grants TO console_app
  USING (account_id = app_account() AND box_id = ANY (app_boxes()) AND box_id = '${installation.diagnosticsBox}' AND account_id = '${installation.diagnosticsBox}')
  WITH CHECK (account_id = app_account() AND box_id = ANY (app_boxes()) AND box_id = '${installation.diagnosticsBox}' AND account_id = '${installation.diagnosticsBox}');
GRANT SELECT, INSERT, UPDATE (id, approved_by, starts_ms, ends_ms, ended_ms) ON rpc_grants TO console_app;
ALTER TABLE rpc_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rpc_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON rpc_jobs TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON rpc_jobs TO console_system;
ALTER TABLE rpc_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rpc_events FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON rpc_events TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON rpc_events TO console_system;
`,
  },
  {
    version: 19,
    d1: ['0043'],
    sql: `
ALTER TABLE rpc_jobs ADD COLUMN reason TEXT CHECK(reason IS NULL OR (result IS NOT NULL AND result = 'unknown' AND reason IN ('none_enabled','mixed','unreported','invalid_reply','call_failed','call_timeout','setup_failed')));
`,
  },
  {
    version: 20,
    d1: ['0044'],
    sql: `
CREATE TABLE member_grants (
  account_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  revision TEXT NOT NULL CHECK (revision <> ''),
  previous_revision TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  organisation_role TEXT NOT NULL CHECK (organisation_role IN ('admin','member')),
  assignment TEXT,
  changed_at BIGINT NOT NULL,
  PRIMARY KEY (account_id, member_id, revision),
  UNIQUE (account_id, member_id, previous_revision),
  CHECK (actor_id <> member_id AND revision <> previous_revision)
);
ALTER TABLE member_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON member_grants TO console_system USING (app_system()) WITH CHECK (app_system());
CREATE POLICY account_rows ON member_grants TO console_app
  USING (account_id = app_account()) WITH CHECK (account_id = app_account());
GRANT SELECT, INSERT ON member_grants TO console_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON member_grants TO console_system;
`,
  },
  {
    version: 21,
    d1: ['0045'],
    sql: `
CREATE TABLE gateway_hosts (
 account_id TEXT NOT NULL, computer_id TEXT NOT NULL,
 gateway_id TEXT NOT NULL, generation INTEGER NOT NULL CHECK (generation > 0),
 inventory_revision TEXT NOT NULL, observed_at BIGINT NOT NULL,
 PRIMARY KEY (account_id, computer_id, gateway_id, generation),
 UNIQUE (account_id, gateway_id, generation)
);
CREATE TABLE gateway_agents (
 account_id TEXT NOT NULL, computer_id TEXT NOT NULL,
 gateway_id TEXT NOT NULL, generation INTEGER NOT NULL,
 agent_id TEXT NOT NULL, upstream_agent_id TEXT NOT NULL,
 PRIMARY KEY (account_id, agent_id),
 UNIQUE (account_id, gateway_id, generation, upstream_agent_id),
 FOREIGN KEY (account_id,computer_id,gateway_id,generation)
 REFERENCES gateway_hosts(account_id,computer_id,gateway_id,generation)
);
CREATE TABLE gateway_machines (
 account_id TEXT NOT NULL, computer_id TEXT NOT NULL,
 gateway_id TEXT NOT NULL, generation INTEGER NOT NULL,
 machine_id TEXT NOT NULL, node_id TEXT,
 PRIMARY KEY (account_id,computer_id,gateway_id,generation,machine_id),
 UNIQUE (account_id,computer_id,gateway_id,generation,node_id),
 FOREIGN KEY (account_id,computer_id,gateway_id,generation)
 REFERENCES gateway_hosts(account_id,computer_id,gateway_id,generation)
);
CREATE UNIQUE INDEX gateway_one_desktop ON gateway_machines
 (account_id,computer_id,gateway_id,generation) WHERE node_id IS NULL;
-- Server only. Keys encoded by provisioning.ts bind the request or order
-- within the account. Store the full record, including provider operation ID.
CREATE TABLE gateway_operations (
 account_id TEXT NOT NULL, operation_key TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY (account_id,operation_key)
);
ALTER TABLE gateway_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_hosts FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON gateway_hosts TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON gateway_hosts TO console_system;
ALTER TABLE gateway_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_agents FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON gateway_agents TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON gateway_agents TO console_system;
ALTER TABLE gateway_machines ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_machines FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON gateway_machines TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON gateway_machines TO console_system;
ALTER TABLE gateway_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON gateway_operations TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON gateway_operations TO console_system;
`,
  },
  {
    version: 22,
    d1: ['0046'],
    sql: `
CREATE TABLE signal_streams (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  gateway_id TEXT NOT NULL,
  generation BIGINT NOT NULL CHECK (generation > 0),
  resource TEXT NOT NULL,
  source TEXT NOT NULL,
  sequence BIGINT NOT NULL,
  observed_ms BIGINT NOT NULL,
  expires_ms BIGINT NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL,
  occurrence TEXT UNIQUE,
  opened_ms BIGINT,
  PRIMARY KEY (account_id, box_id, gateway_id, generation, resource, source)
);
CREATE TABLE signal_receipts (
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  recipient TEXT NOT NULL,
  read_ms BIGINT NOT NULL,
  dismissed_ms BIGINT,
  PRIMARY KEY (account_id, box_id, occurrence, recipient)
);
ALTER TABLE signal_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_streams FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON signal_streams TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON signal_streams TO console_system;
ALTER TABLE signal_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON signal_receipts TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE ON signal_receipts TO console_system;
`,
  },
  {
    version: 23,
    d1: ['0047'],
    sql: `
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
ALTER TABLE customize_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE customize_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON customize_operations TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE (stage, receipt) ON customize_operations TO console_system;
ALTER TABLE customize_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE customize_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON customize_versions TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT ON customize_versions TO console_system;
`,
  },
  {
    version: 24,
    d1: ['0048'],
    sql: `
-- Access registers this definition with the matched PG 24 policy.
-- A revision fences an entire serializable billing operation per account.
CREATE TABLE billing_heads (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL
);
CREATE TABLE billing_records (
  account_id TEXT NOT NULL REFERENCES billing_heads(account_id),
  record_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(account_id, record_key),
  UNIQUE(record_key)
);
-- A provider event is global in a mode, even across organisations.
-- Only rated amounts, never raw prompts or card details.
CREATE TABLE billing_usage (
  account_id TEXT NOT NULL,
  event_id TEXT PRIMARY KEY NOT NULL,
  service_day TEXT NOT NULL,
  service TEXT NOT NULL CHECK(service IN ('tokens','backups')),
  amount_minor BIGINT NOT NULL,
  units BIGINT NOT NULL,
  pending INTEGER NOT NULL CHECK(pending IN (0,1))
);
CREATE INDEX billing_service_day ON billing_usage(account_id,service_day);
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
`,
  },
  {
    version: 25,
    d1: ['0049'],
    sql: `
-- Register with PG 25 after earlier slots.
ALTER TABLE support_tickets ADD COLUMN creation_key TEXT;
ALTER TABLE support_tickets ADD COLUMN creation_digest TEXT;
CREATE UNIQUE INDEX support_ticket_create_retry ON support_tickets (account_id, opened_by, creation_key);
ALTER TABLE support_messages ADD COLUMN notice_published_at BIGINT;
ALTER TABLE support_messages ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX support_messages_retry ON support_messages (ticket_id, author_uid, request_id);
CREATE TABLE notice_preferences (
  account_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('agent.ready','backup.failed','billing','support.reply','incident')),
  channel TEXT NOT NULL CHECK (channel IN ('email','inbox')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  revision TEXT NOT NULL,
  PRIMARY KEY (account_id,recipient_id,category,channel)
);
CREATE TABLE notice_delivery (
  account_id TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  category TEXT NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','sending','sent','dead','suppressed','uncertain')),
  entry_json TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (account_id,delivery_key)
);
CREATE INDEX notice_delivery_queue ON notice_delivery (state,updated_at,delivery_key);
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
`,
  },
  {
    version: 26,
    d1: ['0050'],
    sql: `
CREATE INDEX backup_requests_member_activity ON backup_requests (account_id, box_id, requested_at DESC, id DESC);

-- Additional restrictions on the member reader only. Existing account
-- and system queries retain their policies during shadow comparison.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['backup_requests','agent_appearance','ticket_agent_access','box_wanted_state','box_removals','box_resizes','box_archives'] LOOP
    EXECUTE format(
      'CREATE POLICY member_visibility ON %I AS RESTRICTIVE FOR SELECT TO console_app USING (current_setting(''app.member_scope'',true) IS DISTINCT FROM ''on'' OR box_id = ANY (app_boxes()))', t);
  END LOOP;
END $$;
CREATE POLICY member_visibility ON support_tickets AS RESTRICTIVE FOR SELECT TO console_app
  USING (current_setting('app.member_scope',true) IS DISTINCT FROM 'on' OR
    ((box_id IS NULL OR box_id = ANY (app_boxes()))
      AND (origin_box IS NULL OR origin_box = ANY (app_boxes()))));
`,
  },
  {
    version: 27,
    d1: ['0051'],
    sql: `
CREATE TABLE support_read_positions (
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  viewer TEXT NOT NULL,
  message_id BIGINT NOT NULL,
  unread BIGINT NOT NULL CHECK (unread IN (0,1)),
  PRIMARY KEY (ticket_id, viewer)
);
ALTER TABLE support_read_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_read_positions FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_read_positions TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_read_positions TO console_system;
`,
  },
  {
    version: 28,
    d1: ['0052'],
    sql: 'ALTER TABLE support_messages ADD COLUMN image_data TEXT;',
  },
  {
    version: 29,
    d1: ['0053'],
    sql: `
ALTER TABLE support_chatwoot_delivery ADD COLUMN draft_attempted_at BIGINT;
ALTER TABLE support_chatwoot_delivery ADD COLUMN draft_note_id BIGINT;
`,
  },
  {
    version: 30,
    d1: ['0054'],
    sql: `
ALTER TABLE support_tickets ADD COLUMN closed_by_uid TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_by_name TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_by_kind TEXT;
ALTER TABLE support_tickets ADD COLUMN closed_at BIGINT;
`,
  },
  {
    version: 31,
    d1: ['0055'],
    sql: `
CREATE TABLE support_files (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  message_id BIGINT UNIQUE REFERENCES support_messages (id) ON DELETE CASCADE,
  author_uid TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('application/pdf', 'text/plain')),
  size BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  scan_engine TEXT NOT NULL,
  source_id TEXT NOT NULL UNIQUE,
  attempted_at BIGINT,
  created_at BIGINT NOT NULL,
  UNIQUE (ticket_id, author_uid, request_id)
);
ALTER TABLE support_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_files FORCE ROW LEVEL SECURITY;
CREATE POLICY system_all ON support_files TO console_system USING (app_system()) WITH CHECK (app_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON support_files TO console_system;
`,
  },
]

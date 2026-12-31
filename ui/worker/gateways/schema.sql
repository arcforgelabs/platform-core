-- Access integration input for D1 0045 / Postgres 21. No app grants.
-- Keep this private until Access installs forced RLS and grant checks.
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

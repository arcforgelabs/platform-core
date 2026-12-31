-- Signals definitions for Access to register together as 0046 / PG 22.
-- Only the system service may write evidence or read diagnostic context.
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

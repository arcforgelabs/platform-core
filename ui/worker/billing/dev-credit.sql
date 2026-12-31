-- Dedicated pilot store only. Never submit these intents to subscription checkout.
CREATE TABLE dev_credit_order (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  quote TEXT NOT NULL,
  agent_name TEXT,
  backups INTEGER CHECK(backups IN (0,1)),
  requested_ms INTEGER,
  claimed_ms INTEGER,
  CHECK ((agent_name IS NULL) = (requested_ms IS NULL)),
  CHECK ((backups IS NULL) = (requested_ms IS NULL)),
  CHECK (claimed_ms IS NULL OR requested_ms IS NOT NULL)
);

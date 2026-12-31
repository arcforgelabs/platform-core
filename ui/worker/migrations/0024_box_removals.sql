-- Delete a box from the console (platform#819, #1026). The account's Owner
-- types the box ID again after a fresh sign-in (routes/removals.ts). The
-- console only records the ask. The order runner on the gateway pulls it
-- (runner.ts, GET /api/runner/removals), checks it again with Stripe and
-- Keycloak, stops the box's subscription, takes a last backup and removes
-- the box. Its backups stay 30 days (Jordan, 5 November 2026).
--
-- One removal for each box, ever (box_removals_box): a box ID is never used
-- again, and a halted removal goes on from where it stopped. state: requested (the
-- Owner asked), removing (the runner took it), removed (the box is gone),
-- halted (the runner stopped; its journal names the cause).
CREATE TABLE box_removals (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES checkout_orders(id),
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'removing', 'removed', 'halted')),
  stage INTEGER NOT NULL DEFAULT 0,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX box_removals_box ON box_removals (box_id);
CREATE INDEX box_removals_state ON box_removals (state, requested_at);

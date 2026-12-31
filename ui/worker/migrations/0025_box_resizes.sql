-- Resize a box from the console (platform#814, #1026). The account's Owner
-- grows a Team box to a bigger size of the same build (catalogue/boxes.json
-- grows_from), up only, as Vultr resizes up only (routes/resizes.ts). The
-- console only records the ask. The order runner on the gateway pulls it
-- (runner.ts, GET /api/runner/resizes), checks it again with Stripe and
-- Keycloak, moves the subscription to the bigger price (the prorated part
-- is charged now) and resizes the host in place.
--
-- One open resize for each box at a time (box_resizes_open). state:
-- requested (the Owner asked), resizing (the runner took it), resized (the
-- box runs on the bigger size), halted (the runner stopped; its journal
-- names the cause; a resume goes on from where it stopped).
CREATE TABLE box_resizes (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  box_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES checkout_orders(id),
  from_sku TEXT NOT NULL,
  to_sku TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'resizing', 'resized', 'halted')),
  stage INTEGER NOT NULL DEFAULT 0,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX box_resizes_open ON box_resizes (box_id) WHERE state IN ('requested', 'resizing', 'halted');
CREATE INDEX box_resizes_state ON box_resizes (state, requested_at);

-- The order runner's state (platform#1078), read and written only through
-- /api/runner/* (runner.ts). Rows hold IDs, a state and a stage, never a
-- name, an address or a secret.
--
-- One row per paid order the runner has started. No row: not started yet.
-- state: building (stage 1 to 9), built (stage 9 done, box_id set) or
-- halted (a surprise; the Deploy record is open for Jordan).
CREATE TABLE runner_orders (
  order_id TEXT PRIMARY KEY REFERENCES checkout_orders(id),
  state TEXT NOT NULL,
  stage INTEGER NOT NULL,
  box_id TEXT,
  updated_at INTEGER NOT NULL
);
-- One box is built for one order only.
CREATE UNIQUE INDEX runner_orders_box ON runner_orders(box_id) WHERE box_id IS NOT NULL;

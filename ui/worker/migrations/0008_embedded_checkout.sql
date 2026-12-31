-- Existing orders retain their original checkout-v1 hosted identity. NULL
-- historical effects require reconciliation, never an embedded replacement.
ALTER TABLE checkout_orders ADD COLUMN request_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE checkout_orders ADD COLUMN request_params TEXT;
ALTER TABLE checkout_orders ADD COLUMN request_id TEXT;
ALTER TABLE checkout_orders ADD COLUMN selection TEXT;
ALTER TABLE checkout_orders ADD COLUMN request_livemode INTEGER;
CREATE UNIQUE INDEX checkout_orders_request ON checkout_orders(created_by, request_id);
-- Retries, webhooks and configuration cannot change the provider snapshot.
CREATE TRIGGER checkout_request_immutable BEFORE UPDATE OF request_version, request_params, request_id, selection, request_livemode ON checkout_orders
BEGIN
  SELECT RAISE(ABORT, 'checkout request is immutable');
END;

-- Orders bound to an account (account model Part 1, PR 1.5). The anonymous
-- /buy orders keep NULL here. paid_at is set by the first invoice.paid event.
-- A first box has no account yet: account_name names the account that the
-- first paid invoice makes, and account_id is set then.
ALTER TABLE checkout_orders ADD COLUMN account_id TEXT;
ALTER TABLE checkout_orders ADD COLUMN created_by TEXT;
ALTER TABLE checkout_orders ADD COLUMN agent_name TEXT;
ALTER TABLE checkout_orders ADD COLUMN paid_at INTEGER;
ALTER TABLE checkout_orders ADD COLUMN account_name TEXT;
CREATE INDEX checkout_orders_account ON checkout_orders(account_id);

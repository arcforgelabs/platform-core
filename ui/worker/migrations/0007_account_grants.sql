-- Grants (Jordan, 13 Nov 2026): what an account may buy at a discount. The
-- console database is the authority; staff set a grant through
-- /api/staff/accounts/:id/grants (routes/grants.ts) and each change is a row
-- in account_audit. The checkout puts the grant's Stripe coupon on the
-- session itself, so no person types a code and no code can be guessed.
--
-- promotion is a key of catalogue/promotions.json; tofu/stripe makes its
-- coupon, with a use limit. One live grant per account and product.
CREATE TABLE account_grants (
  account_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  promotion TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, sku)
);
-- The coupon an order was admitted with, fixed when the order is made: a
-- replay of the order (same Stripe idempotency key) sends the same request
-- even if the grant changed since.
ALTER TABLE checkout_orders ADD COLUMN coupon TEXT;
-- The first grant: Arc Forge's own team server (platform#1097 step 8,
-- platform#1166). A reviewed change, as the first staff account is.
INSERT INTO account_grants (account_id, sku, promotion, granted_by, granted_at)
VALUES ('cz9x90', 'team-server', 'arcforge-team-server', 'migration-0007', 1794580000000);

-- Prepaid credits (credits design, 12 Nov 2026): a top-up is paid in Stripe
-- Checkout (payment mode) and held in Metronome as a prepaid commit that
-- lasts 2 years. A row precedes each provider effect, as checkout_orders does.
CREATE TABLE credit_topups (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  sku TEXT NOT NULL,
  price_id TEXT NOT NULL,
  -- What the person pays, GST included, and the commit (price less GST).
  price_cents INTEGER NOT NULL,
  commit_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  session_id TEXT UNIQUE,
  paid_at INTEGER,
  failed_at INTEGER,
  commit_id TEXT
);
CREATE INDEX credit_topups_account ON credit_topups(account_id);
-- One Metronome customer and contract for each account with credits.
CREATE TABLE credit_accounts (
  account_id TEXT PRIMARY KEY,
  metronome_customer_id TEXT NOT NULL,
  metronome_contract_id TEXT
);
-- Signed Stripe events for top-ups, kept once each.
CREATE TABLE credit_events (
  event_id TEXT PRIMARY KEY,
  topup_id TEXT NOT NULL REFERENCES credit_topups(id),
  type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Why a customer left (Jordan, 16 Nov 2026). One row per cancelled
-- subscription, written by the Stripe webhook from the subscription's
-- cancellation_details (cancel-feedback.ts). The Stripe customer portal
-- puts the customer's answer there when they cancel; a cancel from any other
-- path (a missed payment, a staff cancel) still makes a row with Stripe's
-- reason.
--
-- feedback is one of Stripe's eight values or NULL; comment is the
-- customer's own words (at most 5000 characters, never logged).
-- reason is Stripe's: cancellation_requested, payment_failed or
-- payment_disputed. ended_at is set when the subscription ends.
CREATE TABLE cancel_feedback (
  subscription_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES checkout_orders(id),
  account_id TEXT,
  feedback TEXT,
  comment TEXT,
  reason TEXT,
  requested_at INTEGER NOT NULL,
  ended_at INTEGER,
  event_id TEXT NOT NULL
);
CREATE INDEX cancel_feedback_requested ON cancel_feedback(requested_at);

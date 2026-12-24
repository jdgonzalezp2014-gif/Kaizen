-- A deposit hold Stripe let go on its own after 7 days, nobody having captured it (owner, 2026-12-24: "it is returning
-- everything when there is a deposit and an upsell"). Told apart from the team's Release, dated, and logged on the stay.
ALTER TABLE guest_payments ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;
ALTER TABLE guest_payments ADD COLUMN IF NOT EXISTS lapsed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE guest_payment_actions DROP CONSTRAINT IF EXISTS guest_payment_actions_kind_check;
ALTER TABLE guest_payment_actions ADD CONSTRAINT guest_payment_actions_kind_check
  CHECK (kind IN ('refund', 'release', 'capture', 'reminder', 'dismiss', 'adjust', 'lapse'));

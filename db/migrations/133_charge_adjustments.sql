-- What a guest owes, one item at a time (owner, 2026-12-17: "the total and the breakdown — edit each item or remove it").
-- An adjustment = the amount the team set for one item of one stay (waiver, deposit, pet, a check-in extra); 0 = removed.
-- The guest's check-in bill, the pet-fee sweep and the team's breakdown all read it (src/lib/charge-adjust.ts).
CREATE TABLE IF NOT EXISTS charge_adjustments (
  account_id     BIGINT NOT NULL DEFAULT 1,
  reservation_id TEXT NOT NULL,
  item           TEXT NOT NULL,
  amount         NUMERIC(10, 2) NOT NULL CHECK (amount >= 0 AND amount <= 5000),
  reason         TEXT,
  created_by     TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, reservation_id, item)
);
-- The check-in bill as the guest last saw it, before the team's adjustments (guest-stay.ts writes it): the team's breakdown
-- shows amounts without asking Hostaway for every stay.
ALTER TABLE guest_flows ADD COLUMN IF NOT EXISTS bill JSONB;
-- A Resolution Center request that carries several items (the Airbnb check-in): its lines, so each can be edited or removed.
ALTER TABLE upsell_charges ADD COLUMN IF NOT EXISTS lines JSONB;
-- Every edit / removal / restore is on record with who did it.
ALTER TABLE guest_payment_actions DROP CONSTRAINT IF EXISTS guest_payment_actions_kind_check;
ALTER TABLE guest_payment_actions ADD CONSTRAINT guest_payment_actions_kind_check CHECK (kind IN ('refund', 'release', 'capture', 'reminder', 'dismiss', 'adjust'));

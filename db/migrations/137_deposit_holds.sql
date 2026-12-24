-- The security deposit apart from the extras (owner, 2026-12-24): the online check-in saves the card (Stripe customer +
-- payment method; Kaizen never sees the number) and the clock places the hold when it protects the check-out, then lets it
-- go after (src/lib/deposit-hold.ts, functions/_lib/deposit-hold.ts). The hold itself, once placed, is a guest_payments
-- row keyed by its PaymentIntent (session_id = 'pi_…'), so Payments, the stay card, Release / Keep / Refund work as before.
CREATE TABLE IF NOT EXISTS deposit_holds (
  id              BIGSERIAL PRIMARY KEY,
  account_id      BIGINT NOT NULL DEFAULT 1,
  source_session  TEXT NOT NULL,                 -- the Checkout session that saved the card
  reservation_id  TEXT,
  unit_id         TEXT,
  unit_name       TEXT,
  guest           TEXT,
  livemode        BOOLEAN NOT NULL DEFAULT false,
  amount          NUMERIC(10, 2) NOT NULL CHECK (amount > 0 AND amount <= 5000),
  customer        TEXT NOT NULL,
  payment_method  TEXT NOT NULL,
  hold_on         DATE NOT NULL,
  release_on      DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'held', 'failed', 'cancelled', 'done')),
  payment_intent  TEXT,
  error           TEXT,
  todo_id         BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  placed_at       TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, source_session)
);
CREATE INDEX IF NOT EXISTS deposit_holds_due ON deposit_holds (account_id, status, hold_on);
CREATE INDEX IF NOT EXISTS deposit_holds_stay ON deposit_holds (account_id, reservation_id);

-- Every real online check-in saves the card (owner, 2026-12-24: the waiver covers accidental damage only; intentional or bigger
-- damage may still be charged, always after telling the guest). Stripe keeps the card; this keeps only Stripe's ids.
CREATE TABLE IF NOT EXISTS guest_cards (
  account_id      BIGINT NOT NULL DEFAULT 1,
  source_session  TEXT NOT NULL,
  reservation_id  TEXT,
  livemode        BOOLEAN NOT NULL DEFAULT false,
  customer        TEXT NOT NULL,
  payment_method  TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, source_session)
);
CREATE INDEX IF NOT EXISTS guest_cards_stay ON guest_cards (account_id, reservation_id);

-- Guest Services → Payments (owner, 2026-11-27): the team can take a check-in bill (a waiver / deposit / extra picked in
-- the online check-in and not paid) off the Pending list without charging it. Logged as a 'dismiss' on the stay; the
-- bill comes back if the guest changes the picks afterwards. The guest's own page does not change.
ALTER TABLE guest_payment_actions DROP CONSTRAINT IF EXISTS guest_payment_actions_kind_check;
ALTER TABLE guest_payment_actions ADD CONSTRAINT guest_payment_actions_kind_check CHECK (kind IN ('refund', 'release', 'capture', 'reminder', 'dismiss'));

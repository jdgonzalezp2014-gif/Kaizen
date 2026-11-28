-- Guest Services → Payments (owner, 2026-11-27): the team may paste the Airbnb Resolution Center request's own link on a
-- pending RC charge, so "Check…" opens that request instead of the Resolution Center list. Optional; empty = the list.
ALTER TABLE upsell_charges ADD COLUMN IF NOT EXISTS rc_url TEXT;

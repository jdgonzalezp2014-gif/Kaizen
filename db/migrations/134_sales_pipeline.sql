-- Sales & Growth → Pipeline (owner, 2026-12-19; call of 2026-12-13): property owners Kaizen wants to manage for (short-term
-- rental management, zero risk for us). Two lists from Zillow: homes FOR RENT 30+ days (furnished = top priority) and FOR
-- SALE 90+ days, Frisco → Celina / McKinney / Little Elm / The Colony. The first text goes out by Quo from a sales number;
-- the goal of every conversation is an in-person walkthrough with the closer (sales_appointments). Leads arrive in batches (a CSV
-- that Grok builds from public listings, or pasted rows), are worked through stages, and every touch is logged so the
-- next step is always visible. Phone is the dedupe key (E.164, '' when the row had none — then the address is).
CREATE TABLE IF NOT EXISTS sales_imports (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL DEFAULT 1,
  source      TEXT NOT NULL DEFAULT 'csv',          -- 'csv' | 'paste' | 'grok-api' (later) | 'manual'
  label       TEXT,                                  -- what the batch was ("Frisco FRBO 30+ days, Dec 19")
  rows_in     INT NOT NULL DEFAULT 0,
  added       INT NOT NULL DEFAULT 0,
  updated     INT NOT NULL DEFAULT 0,
  skipped     INT NOT NULL DEFAULT 0,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sales_leads (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL DEFAULT 1,
  stage         TEXT NOT NULL DEFAULT 'new'
                CHECK (stage IN ('new', 'contacting', 'qualified', 'proposal', 'walkthrough', 'contract', 'won', 'nurture', 'lost')),
  owner_name    TEXT,
  phone         TEXT NOT NULL DEFAULT '',            -- E.164 (+1XXXXXXXXXX) or ''
  phone_raw     TEXT,
  email         TEXT,
  address       TEXT,
  city          TEXT,
  zip           TEXT,
  property_type TEXT,                                -- house / apartment / condo / townhome
  beds          NUMERIC(4,1),
  baths         NUMERIC(4,1),
  listing_type  TEXT CHECK (listing_type IN ('rent', 'sale')),
  listing_kind  TEXT,                                -- free text from Grok: FRBO / FSBO / agent / expired …
  furnished     BOOLEAN,                             -- furnished for-rent = easiest onboarding, top priority
  price_drops   INT,
  contact_role  TEXT CHECK (contact_role IN ('owner', 'agent', 'manager', 'unknown')),  -- Zillow mostly shows the agent
  contact_company TEXT,
  asking        NUMERIC(12,2),                       -- monthly rent asked, or sale price
  days_listed   INT,
  listing_url   TEXT,
  fit_score     INT CHECK (fit_score BETWEEN 0 AND 10),  -- from Grok, against the criteria in its prompt
  fit_reason    TEXT,
  est_monthly   NUMERIC(12,2),                       -- our projected STR gross a month (the proposal's number)
  est_annual    NUMERIC(12,2),                       -- BNBCalc co-hosting analysis, year one
  est_adr       NUMERIC(10,2),
  est_occupancy NUMERIC(5,2),
  est_owner_net NUMERIC(12,2),                       -- year one after our commission (BNBCalc's "host return")
  est_url       TEXT,                                -- BNBCalc's hosted report — a link to show the owner
  est_comps     JSONB,                               -- top comparables (name, bedrooms, revenue, occupancy, url)
  est_at        TIMESTAMPTZ,
  assigned_to   TEXT,
  next_at       DATE,                                -- the next touch is due
  attempts      INT NOT NULL DEFAULT 0,              -- touches with no answer since the last conversation
  dnc           BOOLEAN NOT NULL DEFAULT false,      -- asked not to be contacted (or replied STOP), or on the Do Not Call list
  intro_sent_at TIMESTAMPTZ,                         -- the first Quo text
  replied_at    TIMESTAMPTZ,                         -- their first SMS answer
  qual          JSONB NOT NULL DEFAULT '{}'::jsonb,  -- qualification answers (occupancy, decision maker, portfolio, …)
  lost_reason   TEXT,
  notes         TEXT,
  import_id     BIGINT REFERENCES sales_imports(id) ON DELETE SET NULL,
  stage_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sales_leads_phone ON sales_leads (account_id, phone) WHERE phone <> '';
CREATE INDEX IF NOT EXISTS sales_leads_stage ON sales_leads (account_id, stage, next_at);

CREATE TABLE IF NOT EXISTS sales_activities (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL DEFAULT 1,
  lead_id     BIGINT NOT NULL REFERENCES sales_leads(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('call', 'sms', 'email', 'voicemail', 'meeting', 'note', 'stage', 'import', 'appointment')),
  outcome     TEXT,                                  -- 'no-answer' | 'connected' | 'callback' | 'not-interested' | 'wrong-number' | …
  body        TEXT,
  by_email    TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_activities_lead ON sales_activities (lead_id, at DESC);

-- The closer's agenda: a call or an in-person walkthrough at the property.
CREATE TABLE IF NOT EXISTS sales_appointments (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL DEFAULT 1,
  lead_id     BIGINT NOT NULL REFERENCES sales_leads(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('call', 'visit')),
  starts_at   TIMESTAMPTZ NOT NULL,
  minutes     INT NOT NULL DEFAULT 30,
  with_who    TEXT,                                  -- who goes / calls (the closer)
  location    TEXT,
  status      TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'done', 'no-show', 'cancelled')),
  notes       TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_appointments_when ON sales_appointments (account_id, starts_at);

-- Outreach settings: the Quo number for owner leads (its own line, apart from guests), staged until switched live.
CREATE TABLE IF NOT EXISTS sales_settings (
  account_id     BIGINT PRIMARY KEY,
  quo_from       TEXT,                               -- +1… or Quo's PN… id; the Quo key is the account's (Settings → Integrations)
  live           BOOLEAN NOT NULL DEFAULT false,
  sender_name    TEXT,
  intro_owner    TEXT,
  intro_agent    TEXT,
  showcase_url   TEXT,
  booking_url    TEXT,
  daily_cap      INT NOT NULL DEFAULT 50,
  cohost_pct     NUMERIC(5,2),                       -- our management fee %, sent to BNBCalc for the owner's net
  closers        TEXT[] NOT NULL DEFAULT '{}',
  updated_by     TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- BNBCalc (owner, 2026-12-19; Derek's tool from the 12-13 call): revenue estimates for owner leads. The account's own key,
-- encrypted like every other one (Settings → Integrations).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS bnbcalc_api_key_enc TEXT;

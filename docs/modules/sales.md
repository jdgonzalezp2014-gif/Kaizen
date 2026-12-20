# Sales & Growth → Pipeline

Owners whose property Kaizen wants to manage (owner, 2026-12-19). First screen of the Sales & Growth module (was a planned page).

## Files and tables
- `src/lib/sales.ts` (+ test) — stages, the CSV contract (headers + aliases, US phones → E.164, dedupe), the follow-up cadence (`afterTouch`).
- `functions/api/sales.ts` — GET list / `?lead=` history; POST `import | touch | move | note | update | remove`.
- `src/screens/Sales.tsx` + `sales.css` — Call list (due today, overdue first, then fit score), Board (drag between stages), lead pop-up, Import pop-up.
- Permissions `sales` (see) and `sales.edit` (work) in `functions/_lib/roles.ts`. Menu: `src/lib/modules.ts` (Sales & Growth → Pipeline).
- Migration `134_sales_pipeline.sql`: `sales_leads`, `sales_activities`, `sales_imports`, `sales_appointments`, `sales_settings`, `accounts.bnbcalc_api_key_enc` — applied 2026-12-19.
- `functions/_lib/quo.ts`: `numberId` exported (the replies sweep resolves the sales number once).
- SOP draft: `.sop-sales-1219.mjs` (run after deploy).

## The process (why it is built this way)
A management deal is won on a revenue number the owner believes, seen in person. Stages:
New → Contacting → Qualified → Proposal → Walkthrough → Contract → Won, plus Nurture (not now, with a date) and Lost (reason required).
- Speed to lead: an import lands in New, due today.
- Most deals die from no follow-up: every open lead always has a next date. No answer → again in 1, 2, 2, 3, 4, 6, 7 days, then Nurture 60 days.
- Qualify (talked): fits our area/size, they decide, a reason to change (vacancy, bad tenant, tired of managing), a timeline.
- Proposal = projected STR income a month (`est_monthly`) vs. what they make now (`asking`); the lead pop-up shows the difference.
- Lost reasons are a short fixed list, so they can be counted and the pitch fixed.

## Grok → Kaizen (the integration)
Now: Grok (its own browser/VPS, shared "hello" account) produces a CSV now and then; someone imports it (file or paste).
Re-imports never duplicate a phone nor move a lead back. Header (any order; aliases accepted, see `COLUMNS`):
`owner_name,phone,email,address,city,zip,property_type,beds,baths,listing_type,listing_kind,furnished,price_drops,contact_role,contact_company,asking,days_listed,listing_url,fit_score,fit_reason,notes`

Criteria (Derek, call of 2026-12-13): pure management, zero risk. Area Frisco → Prosper → Celina, McKinney, Little Elm, The Colony; not Dallas.
List A = FOR RENT on Zillow 30+ days, furnished = ultra important. List B = FOR SALE 90+ days (price cuts = bleeding owner; staged/furnished,
pool = plus). No multi-million homes, no gated luxury communities, no 55+. HOA is NOT a filter (handled in person). Contact is usually the
listing agent — take it; owner lookup (public records) only if the agent pushes back and the lead is worth it.

### The prompt (paste into Grok as is; change the [brackets] if needed)
```
You are a lead researcher for Kaizen Guest Properties, a short-term-rental management company in North Texas. We manage homes
for owners (they keep the home, we furnish if needed, list and run it on Airbnb/Vrbo and pay them). Find homes whose owners are
likely losing money because the home is not renting or not selling.

AREA (only these cities): Frisco, Prosper, Celina, McKinney, Little Elm, The Colony, Texas. Nothing in Dallas.

SEARCH ON ZILLOW, TWO LISTS:
A) FOR RENT — listed 30 days or more. Houses, townhomes, and individually owned condos.
   A FURNISHED home is our top priority: mark it furnished=yes and give it fit_score 9 or 10.
B) FOR SALE — listed 90 days or more. Houses and townhomes.
   Strong signals: price cuts (count them), vacant / staged / furnished photos, pool, 3+ bedrooms.

EXCLUDE: asking above [$1,000,000] for sale or [$6,000]/month for rent; gated luxury estates; 55+ or age-restricted
communities; units in large apartment complexes run by a company; homes clearly lived in by the owner (family photos,
"owner occupied", "tenant in place until …"); listings marked pending, rented or contingent.
Do NOT skip a home because it has an HOA. If the listing says short-term rentals are not allowed, keep it and write
"HOA: no STR" in notes.

FOR EACH HOME capture only what the public listing shows:
- owner_name: the name of the person to contact (owner if it says "for rent by owner" / FSBO, otherwise the listing agent)
- phone: that person's phone exactly as shown. NEVER guess or invent a number; leave it empty if not shown
- email if shown; contact_role: owner, agent or manager; contact_company: the brokerage or management company
- address, city, zip, property_type (house / townhome / condo), beds, baths
- listing_type: rent or sale; listing_kind: FRBO, FSBO or agent
- furnished: yes, partly or no; price_drops: number of price cuts in the price history (0 if none)
- asking: monthly rent or sale price, number only (no $ or commas); days_listed: days on Zillow, number only
- listing_url: the Zillow link
- fit_score 0–10: furnished for-rent = 9–10; for-sale 90+ days with 2+ price cuts and vacant/staged = 8–9;
  other matches = 5–7; weak or unsure = 1–4
- fit_reason: one short sentence on why (e.g. "Furnished 4 bed in Frisco, 52 days for rent, 2 price cuts")
- notes: anything that matters (pool, HOA, "owner says flexible", vacant)

OUTPUT: ONLY a CSV, no text before or after, with this exact header row:
owner_name,phone,email,address,city,zip,property_type,beds,baths,listing_type,listing_kind,furnished,price_drops,contact_role,contact_company,asking,days_listed,listing_url,fit_score,fit_reason,notes
One row per home (no duplicates), quote any cell that has a comma, leave unknown cells empty.
Sort by fit_score, highest first. Aim for [200] homes per run.
```

Later (not built): xAI API key in Settings → Integrations + a scheduled pull (clock) importing straight in as source `grok-api`.

## Outreach (Quo) and the agenda
- Outreach settings (gear on the Pipeline): the Quo **sales number** (own line, not the guests' one), sender name, two first texts (owner /
  listing agent), showcase + booking links, daily cap (default 50), who goes to walkthroughs. **Staged until "Texts are live"** is ticked.
- Outreach tab: leads with a phone and no first text, best first; pick, read the example, tick "checked against Do Not Call", send. Each lead
  is texted once; a sent text moves it to Contacting, due tomorrow for a call. No link in the first text (carriers filter cold links).
- Check replies: reads the sales number's Quo threads for leads texted in the last 21 days; a reply → due today; STOP → Do not contact.
- Lead pop-up: Qualify (8 one-tap questions + red flags), Appointments (Book a call or a walkthrough, Central time), Texts (thread from Quo,
  answer, or send the first text alone), Log a touch, History.
- Agenda tab: calls and walkthroughs by day; Done / No-show (due again today) / Cancel. Booking a walkthrough → stage Walkthrough.

## BNBCalc (revenue estimates)
- Key: Settings → Integrations → BNBCalc (`accounts.bnbcalc_api_key_enc`, encrypted; no free check endpoint — the first estimate checks it).
- `src/lib/bnbcalc.ts` (`cohostBody`, `parseCohost`, tested) + `functions/_lib/bnbcalc.ts` (`cohostEstimate`): POST
  `https://atlas.bnbcalc.com/v1/external/analysis/create/cohost`, header `x-bnbcalc-api-key`, body fullAddress/bedrooms/bathrooms/
  `accomodates` (sic) + `cohostCommissionPercentage` (our fee, `sales_settings.cohost_pct`). Synchronous 201. $0.20 a report, no AI steps.
- Lead pop-up → Income estimate: year / month / night / occupancy / owner's net, 5 comps, the hosted report link (show it at the walkthrough).
  Sets `est_monthly` (the proposal number) + `est_*`; logged in History.
- Written from the docs (their example has placeholder numbers): **not exercised against the live API yet**. Their MCP server
  (atlas.bnbcalc.com/mcp) exists too — not used.

## Limits / care
- Zillow shows owner phones on FRBO/FSBO only; many rows will come without one. Grok can return wrong numbers — the "Wrong number" outcome exists for that.
- TCPA / Do Not Call: check new numbers against the national DNC list before calling; no cold texts (the Do not contact box blocks touches). Texas telemarketing rules: confirm with a lawyer.
- Kaizen never texts on its own: a person presses send for each text or batch (capped a day). Calls are made from the person's phone (tel: link) —
  Quo's API cannot place calls.
- Scraping Zillow is against its terms (owner's decision, 2026-12-13): expect blocks; Grok runs it, Kaizen only imports.

## Open
- Give `sales` / `sales.edit` to the role that sells.
- Owner sends the lead criteria → put them in the Grok prompt (above).
- Calls are made outside Kaizen (owner, 2026-12-19); log their outcome on the lead.
- Owner: BNBCalc API key (hello@ account) in Integrations; run one estimate and compare with the BNBCalc site.
- Owner: create the Quo sales number, fill Outreach settings, read a few staged texts, then switch live.
- Not verified: the Quo replies sweep and the thread on the sales number (written from Quo's reference).
- Next: proposal generator (projected income from our own comparable listings in Finance → Units), assignment per rep, Grok API pull, SMS from Quo after consent.

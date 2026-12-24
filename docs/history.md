# Kaizen OS — decision log (full history)

The long form behind CLAUDE.md and docs/modules/. **Do not read it whole**: code comments cite sections as `§N` — open only the section cited (`grep -n "^## .*N\." docs/history.md`, or `## §N` from 108 on). Kept verbatim; new decisions go in the module doc and, when they need the long form, a section here.

---


## 1. What this is

A short-term-rental management platform for Kaizen Guest Properties — ~27 units, currently run
out of Hostaway plus a Google Sheet. It measures **profit per unit**, not occupancy, shows which
units are mispriced, lets the team record costs and claims, and alerts by SMS.

It is a product the client owns, on infrastructure the client controls. Not a spreadsheet.

## 2. The stack

| Layer | Choice | Free tier |
|---|---|---|
| Repo + scheduled jobs | **GitHub** + Actions | 2,000 min/mo private |
| App + API | **Vite + React on Cloudflare Pages**, API via Pages Functions | unlimited static, 100k fn req/day |
| Database | **Neon** (Postgres) | 0.5 GB, always-free |
| Auth | **Cloudflare Access** — Google sign-in, no auth code | 50 users |
| SMS | **QUO** (formerly OpenPhone) | client's account |
| Domain / DNS | **Cloudflare** | registrar at cost |

This is essentially the stack the client asked for, and it is the right one. An earlier draft of
this project routed around it with Google Apps Script and Sheets — that was a mistake born of
over-reading the "no server" constraint. *Serverless functions are not a server.* A Vercel route
holds a secret exactly as safely as Apps Script does, and the client ends up owning a real
platform instead of inheriting a spreadsheet script.

### 2a. Two choices worth understanding

**Vite, not Next.js.** Next.js earns its keep with server rendering, and this is an auth-gated
dashboard: no SEO, no public pages, and every number is computed in the browser by design (§7).
Running it on Cloudflare needs the `next-on-pages` adapter, which is another moving part that can
lag Next releases. Pages Functions are native — a file at `functions/api/x.ts` *is* the route
`/api/x`, with no adapter. If the client insists on Next.js later it is a contained swap; the
analytics core and the Functions do not change.

**Cloudflare Access, not Auth.js.** Access sits in front of the whole site at the edge, so an
unauthenticated request never reaches a Function at all. It provides Google sign-in, an email
allowlist managed in a dashboard rather than a deploy, and it is free to 50 users. Auth.js would
have meant a session store, a callback route, a login page and secret rotation to arrive at the
same place. **There is no auth code in this project, and that is the point.**

Access forwards the verified identity as `Cf-Access-Authenticated-User-Email` *after* validating
its JWT. It cannot be spoofed from outside because a spoofed request never gets past Access.
Locally there is no Access, so the header is absent and `functions/_lib/auth.ts` falls back to a
loud placeholder — a row written in dev says so in `created_by` rather than impersonating anyone.

### 2b. Runtime constraints that are not preferences

- **No raw TCP on Workers**, so `pg` cannot connect. `@neondatabase/serverless` speaks HTTP.
  This is why the driver choice is not interchangeable.
- **No ambient `process.env`.** Cloudflare passes bindings to the handler, so server modules take
  credentials as arguments. That also makes them testable and gives them no hidden inputs.
- **`functions/` is invisible to Vite.** Server code physically cannot reach the browser bundle —
  a stronger guarantee than a convention about what not to import.

## 3. Architecture

```
┌── GitHub ─────────────────────────────────────────────────┐
│  repo + Actions (cron: sync, scrape, alerts)              │
└───────────────┬───────────────────────────────────────────┘
                │  push → build → deploy
┌── Cloudflare ─▼───────────────────────────────────────────┐
│  Access          Google sign-in at the edge, 50 users     │
│  Pages           static Vite build                        │
│    src/lib/      pure analytics — no network, no framework│
│  Pages Functions functions/api/* — the ONLY place secrets │
│    functions/_lib/   server-only clients                  │
└───────┬───────────────────────────┬───────────────────────┘
        │                           │
  ┌─────▼──────┐            ┌───────▼────────┐
  │  Hostaway  │            │  Neon Postgres │
  │  (live)    │            │  costs, claims,│
  │            │            │  observations, │
  │            │            │  decisions     │
  └────────────┘            └────────────────┘
```

Cloudflare Pages builds from GitHub on every push, with a preview URL per branch and per pull
request. Deployment is `git push`; there is no deploy step to run or forget.

## 4. Where each number comes from

| Data | Source | Why |
|---|---|---|
| Listings, calendar, **reservations** | Hostaway API, live | Theirs. Caching only adds staleness and a refresh nobody presses |
| Costs — fixed and variable | Postgres | Hostaway has no idea what the lease is. Entered by the team in-app |
| Claims | Postgres | Same — does not exist upstream |
| Airbnb live price + ratings | Postgres | Scraped by a scheduled job, not an API |
| Pricing decisions + outcomes | Postgres | Our own derived history |

## 4a. Multi-tenant by shape, single-tenant in fact

Hostaway credentials are **entered in the app and stored per account**, not baked into a
deployment as environment variables. That was a deliberate call: env-var credentials work exactly
once — one deployment, one property manager, forever — and the intent is to be able to sell this
to other hosts.

**Done now because it is nearly free now and brutal later.** Adding `account_id` to five
populated tables, backfilling it, and auditing every query for a missing filter is the class of
migration that leaks one customer's revenue into another's dashboard. Done while `units` was
empty, it cost one file.

**What it is not:** a single-row `accounts` table is not production multi-tenancy. There is no
row-level security, no per-tenant rate limiting, no onboarding, no billing. What it buys is that
adding those is additive rather than a rewrite.

Two details that matter:

- **`units` is keyed on `(account_id, id)`.** A Hostaway listing id is unique only within its own
  Hostaway account; two customers can both own listing `366041` and they are different
  apartments. Every foreign key is composite for the same reason.
- **The backfill `DEFAULT 1` is dropped immediately after.** It existed to fill the one row that
  already existed. Left in place, a future insert that forgets `account_id` would silently file
  another tenant's data under account 1 instead of failing.

**Credentials are encrypted at rest** (`functions/_lib/crypto.ts`, AES-256-GCM via WebCrypto).
The master key lives in `ENCRYPTION_KEY` in the environment, never in the database — an attacker
needs both the dump and the deployment's secrets. GCM rather than CBC because it authenticates:
tampered ciphertext fails to decrypt instead of producing garbage that gets sent to Hostaway as a
credential. The plaintext key never travels back to a browser; a settings screen shows
`maskKey()` output.

## 5. Scope — what this is and is not

| In scope | Notes |
|---|---|
| Profit per unit, per period | The headline. Every screen ends in a net number |
| Portfolio scoreboard vs target | Target is **computed**, never hardcoded — §6 |
| Charts over time, draggable ranges | §7 |
| Expense entry by the team | Fixed and variable, multiple people |
| Claim entry by the team | Severity, cost, status |

| Out of scope for now | Why |
|---|---|
| Outbound CRM | A product on its own |
| Review dispute tracker | Needs per-platform review APIs we do not have |
| Channel live/dark probing | Costly; low value until the basics are trusted |
| Agents that send anything | Agents draft. Humans send. Always |

**Onboarding is self-service.** A new host enters their own Hostaway credentials in Settings and
imports their existing costs/claims spreadsheet as CSV. Nothing about adding a customer touches a
deployment. `/api/import` always previews before writing — an import is the one operation where
being wrong is both easy and invisible — and reports unmatched rows rather than guessing or
silently dropping them.

**Wanted later, schema already allows it:** expense import from Walmart and Amazon invoices. The
`expenses` table carries `source` and `external_ref` from day one (CSV imports already write
`source = 'import:csv'`), so that is a new writer against an unchanged table rather than a
migration.

## 6. Units and targets are variables, never constants

The client's spec prints *"22 live units × $1,500/mo = $33,000"*. Do not hardcode any of the
three.

- **Units go on and off.** The live count is derived at read time from Hostaway (`isListingActive`),
  never counted by hand, never stored.
- **The per-unit target is config**, editable without a deploy.
- **The portfolio target is their product**, so taking a unit offline moves the target instead of
  making the portfolio look like it missed.
- **Monthly targets scale to the period.** Eleven days judged against a month's target is a
  guaranteed red that means nothing.

Every screen showing a target states the unit count it was computed from.

## 7. Graphs and dynamic ranges

The browser fetches once per session and computes every range itself. Dragging a date range must
not hit the network — a chart needs 30–90 buckets and a slider fires per frame.

- Presets live in `src/lib/ranges.ts` and are shared by every screen: MTD, Last 30, Last 90,
  Last month, QTD, YTD, Custom.
- **Bucket granularity is derived from the span**, not offered: ≤31 days daily, ≤120 weekly,
  beyond that monthly. Two years of daily bars is 730 unreadable bars.
- **Buckets clip to the range**, so a part-month reports the part it covers.
- **Partial buckets are flagged**, so a chart can draw the still-filling last bucket differently
  instead of appearing to collapse at its right edge.

## 8. Database

Postgres on Neon — project `frosty-math-62141251`, branch `production`.

Migrations are plain SQL in `db/migrations/`, applied in filename order by `npm run migrate`.
The runner records what it applied in `_migrations`, so re-running is a no-op — a migration you
are afraid to run twice is one nobody runs at all. Each file runs in a transaction, so a syntax
error halfway down leaves no half-built schema.

It connects on `DATABASE_URL_UNPOOLED`: Neon's pooler multiplexes sessions and DDL wants one to
itself. `neon link` writes both URLs into `.env.local`, which is gitignored.

**Applied:** `001_init.sql` (7 tables, 14 indexes), `002_accounts.sql` (tenant scoping,
composite keys, encrypted credentials).

```
units              mirrors Hostaway listings; cached for joins, refreshed by the sync
expenses           id, unit_id (null = shared), start_date, end_date, category,
                   frequency, amount, source, external_ref, notes, created_by, created_at
claims             id, unit_id, date, category, severity, status, description,
                   refund, repair_cost, resolved_on, created_by, created_at
price_observations unit_id, observed_at, hostaway_rate, airbnb_rate, stay_nights, window_start
pricing_decisions  unit_id, detected_at, old_price, new_price, context jsonb,
                   outcome, days_to_book, resolved_at
```

**Append-only where it matters.** `expenses`, `claims`, `price_observations` and
`pricing_decisions` are never updated in place except to resolve an outcome. A retry cannot
double-count and yesterday's dashboard stays reproducible.

## 9. What carries over from `../price-monitor`

A working Apps Script panel against the live Hostaway account. **Port the logic; do not port the
platform.** These are proven against real data and worth reading before rewriting:

| From | Worth keeping because |
|---|---|
| `Code.js` — Hostaway auth, calendar fetch | The API ignores its own filter params; the code re-clamps results and caches which URL spelling works |
| `Finance.js` — proration, reservation handling | Already ported to `src/lib/finance.ts` with tests |
| `Agent.js` / `Checkout.js` / `Ratings.js` | Airbnb price + rating scraping ladder. Fiddly, works |
| `Notify.js` — QUO/SMS | GSM-7 folding and segment counting, already debugged |
| `PriceSuggest.js` — peer pricing | Prices each unit against comparable units in the same portfolio. No scraping needed |
| `Decisions.js` — the decision log | Detects price changes, records outcomes |

**Hard-won lessons that still apply** (the rest were Apps Script quirks and are now irrelevant):

- Airbnb search results with dates show **whole-stay totals**, not nightly rates.
- Hostaway reservations with `totalPrice = 0` are iCal blocks and owner stays; the listing's
  default cleaning fee still resolves, and subtracting it invents negative revenue.
- Hostaway `propertyTypeId` is opaque per account — id 1 and 2 on this account mean apartment and
  house, confirmed against the listings themselves.
- Airbnb says "Entire condo" for most US apartments; matching on exact type strings throws away
  most of the real comp set.

## 10. Decisions already made — do not re-open without a reason

1. **Postgres, not Sheets.** The client owns the platform. Hand-entry happens through app forms.
2. **Secrets only in API routes and Actions.** Never in a component, never in a public env var.
3. **`src/lib/` stays pure.** No fetch, no framework. It is the part that outlives host choices.
4. **Profit is the headline**, not occupancy. Every screen ends in a net number.
5. **Agents draft, humans send.** Nothing writes a price to Hostaway. Autonomy is earned through
   the decision log.
6. **Alert on change, not on state.** Fire once when a condition begins, once when it resolves.
7. **Ugly and working before pretty.** The client's own spec puts the visual layer last.

## 11. Build order

| Phase | Ships | Status |
|---|---|---|
| 0 | `src/lib/` analytics — proration, ranges, series | **done**, tested |
| 1 | Vite scaffold, Pages Functions, Hostaway client, `/api/portfolio` | **done**, builds |
| 2 | Neon project linked, schema applied, migration runner | **done** |
| 3 | `/api/sync-units` — populate `units` from Hostaway | built, **not yet run** |
| 3b | Settings screen — credentials, targets, sync | **done** |
| 3c | CSV import for existing costs and claims spreadsheets | **done** |
| 4 | Connect GitHub → Cloudflare Pages, enable Access | needs a human |
| 5 | Money screen: scoreboard, net by unit, net over time | **done** |
| 6 | Expense + claim entry forms | |
| 8 | GitHub Action: nightly scrape + QUO alerts | |
| 9 | Decision log view | |

Phases 2–3 are account setup, not code. Everything after is the demo.

## 12. Open questions — need a human, do not guess

- Neon project and connection string — who creates it.
- Which Google accounts may sign in.
- Domain: none yet. Vercel's free URL is enough until the client has seen it work.
- `TARGET_NET_PER_UNIT` — the spec says $1,500; confirm it is current.
- The spec says 22 units; Hostaway returns 27. Confirm before it goes on a screen.
- Ownership and payment terms. **Not a technical question — do not resolve it in code.**

## 13. Conventions

- **Comments explain *why*, never *what*.**
- **Verify before building on it.** Static checks do not catch runtime or layout failures. If a
  layer has never run, say so rather than stacking another on top.
- **Delete work that nothing reads.**
- **State limitations in the UI**, not only in comments. A number whose basis is thin says so. The
  Money screen refuses to show a clean green board when no costs are recorded — it says net is
  revenue only, because a board that means "we have not entered our expenses" is worse than none.
- **Charts follow `dataviz`.** Status colours are the validated trio (`#0ca30c` / `#fab219` /
  `#d03b3b`) and always ship an icon and a word: warning sits below 3:1 on a light surface by
  design, so colour never carries meaning alone. Bucket granularity comes from the range length,
  partial buckets are hatched rather than hidden, and axis labels are selective.
- **"It deployed" and "it works" are different claims.** Three times now something typechecked,
  built and was wrong in a way only a real request could show: two Apps Script load-time crashes
  and an auth helper that failed open. Static checks verify the code does what it says; they
  cannot tell you the assumption underneath was false.

## 14. Hostaway fields, confirmed against the live account

Probed 2026-09-17 on account 144914. These are observed values, not
documentation — the published reference does not describe most of them.

**On a listing** (`GET /listings`):

| Field | Meaning | Trap |
|---|---|---|
| `price` | default nightly rate | the calendar overrides it per night |
| `cleaningFee` | what the **guest is charged** | this is REVENUE, not the cleaner's pay |
| `weeklyDiscount` | **multiplier**, e.g. `0.85` = 15% off | `0` means unset, and `(1-0)*100` is a free stay |
| `monthlyDiscount` | multiplier, e.g. `0.75` = 25% off | same |

Conversion lives in `discountPct` / `discountMultiplier` in
`functions/_lib/hostaway.ts` and nowhere else. The zero guard is the
whole reason they are functions.

**On a calendar day** (`GET /listings/{id}/calendar`): `date`, `price`,
`status` (only ever `available` | `reserved` | `blocked` on this
account), `isAvailable`, `minimumStay`.

**The cleaning number is two numbers.** Hostaway's `cleaningFee` is what
the guest pays. What the cleaner is paid lives in the host's own sheet
and comes in via `/api/cleanings`. Conflating them is wrong twice over —
it inflates revenue and deletes a cost on the same booking.

### Writes
`PUT /listings/{id}` takes a partial object and is documented.
The calendar write is **not** documented — `functions/_lib/hostaway.ts`
tries `PUT`, then `POST`, then an array body, and decides success only by
**reading the range back**. A 200 that changed nothing is the one outcome
the decision log must never record as applied.

## 15. Blocked is not empty

Four units in this portfolio are blocked solid for the next 30 days.
Occupancy is measured against **sellable** nights (open + sold), never
calendar nights, so those units report as `offline` rather than 0%.

With calendar nights as the denominator they read 0% and sort to the top
of "needs a discount" — recommending a price cut on units nobody can
book. `src/lib/forward.ts` holds the rule and `forward.test.ts` pins it,
along with the related trap that `occupancy || fallback` treats a real
0% as missing and buries the most urgent row in the table.

Three states that must stay distinct: **sold**, **open**, **blocked**. A
unit that is 100% blocked is neither fully occupied nor empty; it is out
of service.

## 16. Costs have two shapes

**Fixed** is a recurring *line* — Lease, Internet — with **one row per
month**. Editing August edits August; last year does not move. A line is
identified by `(account_id, label, unit_id, start_date)` and a unique
index makes "carry forward" idempotent, which matters because the button
gives no sign it worked the first time and will be clicked twice.

**Variable** is dated and one-off, charged to a unit (a repair) or shared
and divided across active units.

Fixed is presented as a **grid: one row per unit, one column per cost
type** (Lease, Internet, Pool maintenance…), one month at a time. A flat
list answers "what did we spend"; the grid answers "what does each unit
cost to keep", which is the question behind every per-unit number here.
It also makes a hole visible — an empty cell in a column every other
unit fills is a bill someone forgot to enter, which a list hides.

Columns are derived from the labels present this month plus those seen in
the last three, so an unfilled month still shows the shape of the one
before it. The shared row divides by units that are **active and not
parked**; a parked unit keeps its own row, because it still has a lease.

`unit_id IS NULL` means shared. Amounts are never edited in place except
through the month upsert; a correction is a new row.

## 17. Price changes are recorded before they are pushed

`POST /api/pricing` writes the decision **first**, then attempts
Hostaway, then updates the row with what actually landed
(`push_status`: `none` | `applied` | `partial` | `failed`).

A push that fails must leave a row saying so, never no row. The log's
only purpose is learning which price moves filled nights, and it is
worthless if it silently contains just the successes.

The evidence — occupancy, open nights, old price — is frozen at decision
time. It cannot be recovered afterwards, because by then the discount has
already changed the thing that prompted it.

`pricing_decisions` has a foreign key to `units`, so a price change
before the first listing sync fails on the INSERT. That is handled as a
setup message, not a 500.

## 18a. The cleanings sheet

Published CSV, stored per account in `accounts.cleanings_csv_url`. It is
a **log** — one row per clean, with `Unit`, `💲 Price`, `🧽 Deep`,
`Cleaner` — not a per-unit rate table.

Two things follow:

* Header keys are normalised by stripping everything that is not a
  letter or digit, because `💲 Price` otherwise normalises to `💲price`
  and a lookup for `price` silently reads empty. That is an import which
  reports zero matches instead of an error.
* The per-unit cost is the **median of the standard (non-deep) cleans**,
  not the most recent. The same unit legitimately shows different prices
  — P2-1304 appears at both $35 and $70 — so "latest wins" would swing
  its recurring cost by double depending on who cleaned last. Deep cleans
  are held out and reported separately.

Rows with no price ("Not needed", "TBD") are skipped, never counted as
zero. Coverage is partial by nature: 10 of 27 units at the last run.

## 18b. Sync was broken from migration 002 until 2026-09-17

`syncUnits` upserted with `ON CONFLICT (id)` and never passed
`account_id`. Migration 002 had made the primary key `(account_id, id)`,
and Postgres rejects an `ON CONFLICT` target with no matching unique
index — so **every sync failed outright** and `units` stayed empty. That
in turn blocked costs, claims and price decisions, all foreign-keyed to
it, and the failure surfaced only as "no units yet".

It typechecked the whole time. Nothing but running it could have found
it. See §13 on the difference between deployed and working.

## 19. The revenue-manager metric set

`src/lib/revenue.ts`, all pure and tested. Occupancy alone routinely
points the wrong way; these are what make it a verdict.

| Metric | What it answers | Why it earns its place |
|---|---|---|
| **RevPAN** | money per available night | occupancy and rate in one dollar figure |
| **ADR achieved** | what sold nights actually got | the benchmark the asking price is judged against |
| **Open ask** | average price on still-open nights | was "Asking", which said nothing on its own |
| **Pickup (7d)** | nights booked in the last week | occupancy is a level; pickup is the derivative |
| **Lead time** | median days from booking to arrival | says whether an empty night is a problem *yet* |
| **Orphan nights** | gaps shorter than their minimum stay | unbookable at any price — the minimum is the lever |
| **Pace** | points vs portfolio median occupancy | the only benchmark available until comp data exists |

Two of these change decisions the most:

* **Lead time.** P2-4304 books 1.5 days out, so 33% occupancy thirty days
  ahead is normal for it. Discounting it gives away rate for nothing. The
  `books-late` signal says this explicitly rather than leaving it to be
  inferred.
* **Orphan nights.** A two-night gap under a three-night minimum cannot
  be booked at any price. Without this it sits in the "discount harder"
  pile forever while the discount does nothing, because price was never
  the blocker.

`signals()` turns these into sentences with the number attached — never
a mood, always a falsifiable claim. Every signal ships an icon and a
word; colour never carries the meaning alone.

**Market rate is deliberately an empty slot on the card**, labelled "not
connected". The comp set is the biggest missing input to any of these
decisions, and a visible hole says so; omitting the row would let the
card read as though the picture were complete.

## 19a. A signal that fires on half the portfolio is wallpaper

The first overpricing test was `ask > adr × 1.25`. It flagged **11 of 23
units**, which is not a finding, it is decoration.

The mistake was treating an absolute multiple as meaningful. Asking sits
above achieved ADR *everywhere*: the nights still on sale are the less
wanted ones, and length-of-stay discounts pull the achieved figure down
further. This portfolio's normal gap is **18%**.

It now calibrates against `portfolioAskRatio()` — the portfolio's own
median ask-to-ADR ratio — and flags a unit only when its gap runs well
above that. Four units flag, at 56% and up. It also self-calibrates per
host and per season instead of freezing one market's habits into a
constant.

The general rule, worth applying to every future signal: **check the
distribution on real data before shipping a threshold.** A test that
passes its unit test and fires on half the portfolio is still wrong.

## 19b. The verdict leads, the metrics support

A card printing seven equal-weight metrics makes the reader do the
diagnosis on every unit, every time — so it does not get done. `verdict()`
returns one headline and one sentence with the numbers in it; the metrics
sit underneath in a quiet line as the evidence.

Check order is most-actionable first, because a unit is often several of
these at once:

1. **Gaps too short to book** — the only one a price cannot fix
2. **Priced above what it earns** — the cause, named before the symptom
3. **Too early to tell** — lead time excusing a low number
4. **Not moving** — zero pickup with nights open
5. **Gone quiet** / **Effectively full** / **Filling**

## 20. Design notes

Money is formatted through `src/lib/format.ts`, pinned to `en-US`.
`toLocaleString()` with no locale follows the BROWSER: on a Spanish-locale
machine $66,819 rendered as "$66.819", which reads as sixty-six dollars.

The global `input, select, textarea { display: block; width: 100% }`
rule was making every inline control span the page and push its own
buttons onto the next line. Full width is now opt-in via `label > input`.

Screen grammar: **cards where a decision happens, compact tables where
one does not.** The groups that need action render as cards with the
occupancy bar, metrics and signals; "On track" and "Not taking bookings"
are dense rows.

The occupancy bar is drawn against the **portfolio median**, not against
100%, with a tick marking it — the comparison is the point. One axis,
one reference line, signed point difference in the label so the reader
does no arithmetic.

Status colours are the validated reference steps (`--good #0ca30c`,
`--warn #fab219`, `--crit #d03b3b`, `--series-1 #2a78d6`). Checked with
the dataviz validator against this app's dark surface `#191f27`:
contrast ≥3:1 and CVD separation ΔE 11.3 both pass. The lightness-band
flag on the warning yellow is the documented status-colour case, covered
by the icon+label pairing.

## 18. Occupancy is a guardrail, not the opposite of profit

The tagline once read "Profit per unit. Not occupancy." That framing was
wrong and the owner said so: occupancy was *his* proposed guardrail,
dismissed by a boss who reads only dollar figures.

Both numbers are gameable alone. Profit clears on a half-empty calendar
at a high rate; occupancy hits 86.7% against a 60.7% market on $63
RevPAR. So occupancy sits **beside** net in the unit table, with a floor
breach marked, and RevPAN is in the hero row — RevPAN being occupancy
expressed in dollars, which is the version that survives contact with a
boss who only sees money.


## 21. Gemini suggestions

`functions/_lib/gemini.ts`, key stored encrypted per account like the
Hostaway one, never returned to the browser. Structured JSON output
against a fixed schema — free text is where an unsourced claim hides.

The real risk is not bad prose, it is **an invented market**. Asked what
a unit should cost, a model will happily produce a confident comparable
rate for a town it has never seen, and that number would then be written
to a live calendar. So the prompt carries only figures measured from this
account, states plainly that there is no market data, and requires a
`missing` field — which makes the model say what it could not see instead
of papering over it. Output is bounded again on the way back: a rate above
3× the current ask is discarded rather than shown.

It never writes to Hostaway. Every suggestion is recorded in
`pricing_decisions` with `origin='agent'` and `push_status='none'`, so
when a human later moves that price, the advice sits beside what they
actually did and `alignment` becomes answerable rather than anecdotal.


## 22. Units is a list, not a wall of cards

Twenty-three expanded cards is a scroll, not a workspace. The screen is a
**traffic light per unit** — colour plus a three-word finding, scanned in
seconds — and **one row opens in place** with the metrics, calendar, open
stretches, Gemini's read and the price controls together.

Nothing modal. A dialog covers the very list the unit is being compared
against, which is the comparison the whole screen exists to support.

Colour never carries meaning alone: the dot is the scan, the word beside
it is the meaning.

## 23. Revenue breakdowns

`src/lib/breakdown.ts` — `byChannel()` and `byCategory()`, both running
the SAME window arithmetic as the headline figures
(`reservationContribution`, `prorateCosts`) rather than re-deriving
totals. A breakdown whose parts do not add up to the number above it is
worse than no breakdown.

Channel labels are grouped, and two mappings are not obvious:

* **`bookingengine` is Direct, not Booking.com.** It is Hostaway's own
  direct booking engine, and a substring test for "booking" claims it for
  the OTA — quietly moving commission-free revenue into the channel you
  pay 15% to. Direct is therefore tested first. A unit test pins this.
* **`customIcal` is "Blocked (iCal)".** Owner holds and cross-platform
  blocks: nights occupied, nothing earned. Listing them as a sales
  channel invites someone to read a $0 ADR as a pricing failure rather
  than a blocked calendar.

Live shape, 2026 YTD: Airbnb 63%, Direct 13%, Vrbo/Expedia 10%,
Partner 7%, Booking.com 6%.

Bars are scaled to the **largest slice**, not to 100%, so small rows stay
legible instead of collapsing to a sliver. Sorted largest first, because
the question is always which slice is biggest — a pie makes that harder
to answer, not easier.


## 24. Filters, and one vocabulary for the traffic light

`src/components/Filters.tsx` is shared by Units and Revenue. Three axes,
because they are three different questions: **status** (what needs me),
**location** (where), **search** (this one).

A red chip must mean "this needs me" on either screen or the filter stops
being trustworthy — so Revenue applies the same light to *money* that
Units applies to the calendar: `bad` at 25% or more under target, `warn`
under target, `ok` at or above. Filters are always visible; a hidden
filter still applied is the fastest way to make someone distrust a number.

Locations come from Hostaway's `city`/`state`. This account: Frisco TX
(25), Austin TX (1), Celina TX (1).

## 25. Local events, and the only outside input

`fetchLocalEvents()` is a **separate, grounded** Gemini call using
`google_search`. Separate because grounding and `responseSchema` do not
combine reliably, and the structured recommendation is the part that must
not degrade — so the search runs first and its prose becomes one more
input to the constrained call.

This is the **only** place the model may reach outside the supplied
figures, so it returns its sources and the UI shows them verbatim behind
a disclosure, with "verify before pricing against it". An event that does
not exist is exactly the kind of confident detail that would otherwise
justify a price rise.

It fails soft: no events must never mean no advice. But the error is
*reported*, because silently missing events look identical to "none
found", and those are different facts.

**`gemini-2.5-flash` is retired** — the API answers 404, "no longer
available to new users". Default is now `gemini-3.6-flash` (migration
007). A 429 means the key's free-tier quota is spent; both are turned
into sentences that say what to do rather than a raw error blob.

## 26. The advice runs on open

Expanding a unit fires the suggestion immediately, so by the time the
calendar has been read the answer is there. It runs **once per unit**,
deliberately not on date-range changes — that would fire a paid call on
every click in the calendar. "Re-run for these dates" is explicit.

## 27. No tagline, no modals

The header tagline restated a framing the owner had already lost an
argument about with his boss, and a slogan nobody reads is vertical space
on a screen whose job is a list. Removed.

The glossary renders **in place**, not as a dialog: a modal covers the
very table whose column you are trying to understand, making reading the
definition and applying it two separate trips. Same reason the price
workspace is inline.


## 28. Day / night, day by default

The theme is an **explicit `data-theme` attribute**, never
`prefers-color-scheme`. Day is the default by choice, and a media query
would silently override that for anyone on a dark OS — which is most
laptops. The attribute is set by an inline script in `index.html` before
first paint, so there is no flash and no state where the two could
disagree. `color-scheme` rides along so native date pickers, selects and
scrollbars follow; this app is mostly form controls, and a light date
picker on a dark panel is the giveaway that a theme was half done.

Stored in `localStorage` under `kaizen-theme`, wrapped in try/catch: a
blocked store must cost the preference, never the page.

### What the theme flip actually broke

**Warning amber.** `#fab219` is correct on the dark surface (9.49:1) and
**1.83:1 on white** — invisible for a 9px dot. Light mode uses `#b06a00`
at 4.28:1. It is the only status step that differs per theme.

**And darkening does not fix colourblindness.** Amber and green converge
under deuteranopia; every candidate tested scored ΔE 2–5 against the
green, which is the well-known reason traffic lights are a poor
accessibility pattern. So the lights carry a **shape**: `● ok`,
`▲ warn`, `■ bad`, `○ off`. Colour reinforces, never carries.

**Two tokens were marginally short in day mode** and would have failed
quietly rather than visibly: `--muted` measured 4.26:1 on the page
background, and the link blue `#2a78d6` measured 4.42:1 on white — both
under 4.5 for small text. Now `#636e7c` (4.83) and `#2470cc` (4.92).

Every text and status pair in both themes is verified ≥ its bar. Re-check
with the contrast script pattern in the history if these tokens move.


## 29. Two gates, not one

`functions/api/_middleware.ts` guards every `/api` route. Endpoints still
call `identify()` themselves — deliberate duplication, so a route stays
safe if this file is ever moved.

What the middleware adds is the check nothing was doing: whether the
person Access vouched for is on **this account's** allow-list
(`accounts.allowed_emails`). The column had existed since migration 002
and was displayed in Settings, but was never enforced.

It did not matter while login was one-time-PIN, because the Access policy
named the individual addresses and the two agreed by construction. It
matters the moment Access points at a public identity provider: a Google
policy is written as a rule (`any @gmail.com`), which is one careless
edit from "anyone with a Google account". **Access decides whether you
reach the app; the allow-list decides whether you are one of ours.** Same
failure would otherwise take out both.

Rules that keep it usable:

* **Empty list = allow any authenticated caller.** Turning this on must
  not lock out the only person who could add themselves to it.
* **A database failure returns 503, never a pass.** An authz check whose
  failure mode is "allow" is not a check — the same lesson as the
  fail-open `identify()` in §13.
* Addresses are normalised on save and compared lower-cased, or a stored
  `Me@Gmail.com ` silently never matches and the list looks broken.
* The Settings form **refuses to save a list you are not on**, rather
  than explaining it afterwards.
* Scoped to `functions/api/`, not the functions root: a root middleware
  also intercepts static assets, and a 403 there serves a blank page
  instead of a sign-in.


## 30. Calendar: the band, and saying what the dates do

Three fixes from watching it in use:

**Selection is a continuous band**, rounded at its two ends, not a border
per cell. The default range covers the whole window, so a per-cell
outline made all thirty nights look individually picked and the range
impossible to read. The band is 3px and sits above the day pills, which
are drawn as an inset `::before` so the two can overlap.

**Open stretches moved ABOVE the calendar.** Sitting between the calendar
and the rate fields they read as part of the pricing form, when they are
a way of *choosing* the dates — the step before.

**An `Effect` line states what the selection does.** The calendar shows
which nights are picked; it cannot show what picking them changes, and
the two levers behave differently: a nightly rate touches exactly the
selected open nights, while a weekly or monthly discount is a
listing-wide setting the dates do not bound at all. That distinction was
previously only in the confirm step, which is too late to be steering the
choice.

Cells are 38px and the months are centred — a calendar pinned left under
full-width fields reads as debris rather than a control.

**An open row lifts out of the list.** It is a workspace, not the list
carrying on: a 2px ring, its own corners, a shadow, and a 4px bar in its
status colour down the left edge. The ring is an inset shadow rather than
a border so nothing reflows when a row opens and the list does not jump
under the cursor, and `.ulist` dropped `overflow: hidden` (which would
have clipped the lift) in favour of rounding the first and last rows.

Both lists are accordions — `open` holds a single id, so opening one
closes the other. The lift therefore never has to tile.

Dead `.modal*` CSS removed: every panel that once opened as a dialog now
renders in place.


## 31. "Active" was never actually checked

`fetchListings` decided a listing was active with:

```js
l.isActive !== false && l.status !== 'inactive' && l.listingStatus !== 'inactive'
```

**None of those three fields exist** on Hostaway's listing object. The
expression was always true, so every listing was active and the sync
reported "0 inactive" from the day it was written.

It surfaced when a **Draft/Archived** listing topped the "needs a
decision" list with $13,560 supposedly at stake. An archived listing
still returns a calendar full of *available* nights, so every downstream
test read it as a healthy unit sitting empty. Occupancy 0%, nothing
booked, 30 nights open — a perfect false alarm on something nobody can
book.

The field that carries this is **`specialStatus`**: `null` on a live
listing, `"archived"` on one taken down. Confirmed on this account:
exactly one listing has it, and that listing also has every channel
export `null` while the other 26 export to 1–5 channels.

Rules:

* Only **known** non-live values disqualify (`archived`, `draft`,
  `inactive`, `disabled`, `deleted`). An unrecognised status keeps the
  listing active and is carried to the UI as a label, so a new Hostaway
  value shows up as something to investigate rather than silently
  deleting a working unit from the portfolio and its target.
* `classify()` checks it **before the calendar**, since the calendar is
  exactly what makes an archived listing look healthy.
* Stored in `units.special_status` at sync time, so the portfolio target
  excludes it without a calendar sweep — the same shape as `parked`.

Live counts now: 27 listings, **22 active**, 1 archived, 4 parked. The
target moved from 27 × to 22 × the per-unit figure.

The general lesson is the same one as the composite-key sync bug: a
condition naming fields that do not exist typechecks perfectly and is
always true. Only comparing it against the real payload finds it.


## 32. Channels, public rating, and what Airbnb actually serves

Two different kinds of fact, reported as two:

**Publication is certain and free.** Hostaway's listing object carries
`airbnbExportStatus` + `airbnbListingUrl` (and the same pair for Vrbo,
Booking.com, Expedia, Google, Marriott). `exported` AND a URL is what
"bookable there" means — both, because Expedia and Google hand back a
generic city-search URL for listings they do not carry, so a URL alone
proves nothing.

Live: 23 of 27 on Airbnb. The four without are Charger Luxe (archived),
CL2211 and CL2349 (parked) — and **Kingsford Home**, which is not on
Airbnb while *Kingsford Duplicate* is. More evidence for the duplicate.

**As of 2026-09, Airbnb serves nothing readable.** Tested from the
sandbox AND reported from the deployed Cloudflare app: the direct request
returns a 3 kB shell or a soft 404, and the Jina reader returns 0–1 kB
with a key, across every engine it offers (`markdown`, `browser`,
`browser` + wait-for-selector, `html`). This is not a configuration
problem and no key fixes it.

The code tries on every load and will start working the moment that
changes. The message says so plainly rather than suggesting a key the
account already has — telling someone to add what they added reads as
"you did it wrong" for something outside their control. Nothing else on
a unit card depends on it.

**The DIRECT request
is the mechanism — the old Apps Script project read ratings straight from
the origin via `fetchRawHtml_` and never used a proxy. Jina is a
fallback, and optional.

Whether the direct read works depends entirely on the **egress**. From
the development sandbox, three listings tested returned Airbnb's soft
404: a 200 carrying a 3 kB shell, no rating, no price, no JSON-LD — with
full browser headers and no redirect, so the address is refused rather
than the headers being wrong. **Cloudflare's edge is a different egress
and was never tested from here**; the direct call is tried first on every
request rather than assumed dead.

`looksLikeListing()` checks the response IS the listing — length, soft
404, bot challenge, whether the room id appears — before anything is
extracted. A blank rating for "Airbnb refused us" and a blank rating for
"no reviews yet" must never look the same in a dashboard, and the message
now distinguishes which stage failed.

`src/lib/scrape.ts` is the extraction ladder, ported and tested: JSON-LD
→ embedded state JSON → meta tags. A model is never asked to read a
number a parser can find. Only specific key names are trusted — generic
ones like `score` match unrelated numbers and produce confident nonsense
— and a price outside a plausible band is treated as a different field,
because a wrong price is wrong by a factor, not a margin.

Readings land in `price_observations` only when something was actually
read; a table of nulls would bury the real series it exists to keep.


## 33. The expanded panel is two columns

Stacked, an opened unit ran to about two screens — so the calendar, the
control the whole panel exists for, sat below the fold behind numbers
that had already been read.

Now: the verdict spans the full width (the one thing to read first), then
**evidence left** (metrics, occupancy bar, channels and rating) and
**action right** (open stretches, calendar, effect line, rate controls,
Gemini). One column again below 1080px, where a 7×38px month grid cannot
sit beside anything.

`main` widened to 1340px to give those two columns room.

Opening a row **scrolls it to the top of the viewport** — near the bottom
of a list of twenty-three, the panel otherwise opens entirely below the
fold and the click looks like it did nothing. It only scrolls when the
row is not already comfortably in view: nudging the page under someone
who can already see it is worse than not scrolling.


## 34. Apps Script scrapes; Kaizen stores. Egress, not power

Apps Script reads Airbnb listing pages fine. This app cannot — and the
reason is not capability, it is **whose address the request leaves
from**. `UrlFetchApp` egresses from Google's ranges, which Airbnb serves.
Cloudflare Workers, a VPS and the Jina reader are all turned away, and no
key or engine setting changes that.

So the scraper stays where it works. `POST /api/observations` takes what
it read and writes it to `price_observations`; the unit card shows a live
read when one is possible and the **last stored reading, dated**, when it
is not — a rating read yesterday from somewhere that works beats a blank
read from here.

Details that matter:

* **Its own credential**, not a person's: a script has no browser to sign
  in with, and revoking it must never cost anyone their login. Generated
  server-side, shown once, stored encrypted.
* **Constant-time comparison.** A token checked with `===` leaks its
  length and prefix to anyone timing the responses, and this one guards
  writes.
* Listed **explicitly** in the middleware's exempt set, never
  prefix-matched — a prefix rule is one typo from exempting everything
  beneath it.
* Rows match **by unit name**, because a sheet says "CL1339" and has
  never heard of a Hostaway listing id. Unmatched names are returned,
  never guessed.
* An observation with no rating, rate or total is dropped: nulls would
  bury the series the table exists to keep.

**The guest quote is stored as BOTH a total and a nightly rate**, with
the window it belongs to. They are not interchangeable: the nightly
figure compares across units and dates, the total is what a guest
actually sees and carries the fees and tax. Deriving either from the
other needs the night count, which is the first thing to go missing.

The dashboard column `✅ Airbnb Live` holds the **stay total** —
`Agent.js` writes `Math.round(pd.total)` — so `Kaizen.gs` divides by
`Nights` before sending a nightly rate. This project has already made
that exact mistake once, when comp prices were 30-night totals read as
nightly: every comparison was out by a factor of thirty and looked
entirely reasonable. A row with no night count sends no rate at all.

The card shows the gap: *"We ask $175/night · a guest is quoted $247 —
41% more once fees and tax are added."* That difference is why a unit can
look competitive in Hostaway and expensive on Airbnb, and nothing else in
the app would surface it.

**One Cloudflare step is still needed.** Access sits in front of
everything, so an Apps Script POST is redirected to a login page before
it reaches the function. Add an Access application for the path
`/api/observations` with a **Bypass / Everyone** policy — the endpoint
authenticates itself with the token, which is the stronger check for a
machine client anyway.


## 35. Two analyses, and saying which is which

An open unit carries a rule-based read at the top and Gemini's at the
bottom, and they reach the same conclusion most of the time. Unattributed
that made the second read as padding, and left no way to tell which to
believe when they differed.

Both now carry a byline: **"Read from your booking data"** for the rules,
**✦ Gemini** for the model. Two words each, and the ambiguity is gone.

`agreement()` compares the two and labels it — **agrees with the read
above** or **differs from the read above**. It compares the DIRECTION of
the advice, not its wording: a model phrasing "hold" as three sentences
about lead time is still saying hold. The disagreement chip is the one
that gets colour, because it is the only case where the model is telling
you something the rules did not.

Never defaults to "agrees" when there is no advice yet — a corroboration
badge on a card where nothing has answered is worse than no badge. A
test pins that.

Metric labels were shortened (`Asking, open nights` → `Open ask`, `ADR
achieved` → `ADR`) because they were wrapping onto two lines and pushing
their own values out of alignment.


## 36. Four channel states, one warning

`src/lib/channels.ts`. Four different situations were sharing one blank
space and one long paragraph, and they call for different reactions:

| state | mark | means | needs doing |
|---|---|---|---|
| `unpublished` | ○ | never put there | nothing |
| `ok` | ● | current reading (live, or stored ≤3 days) | nothing |
| `stale` | ◐ | had readings, they stopped | probably nothing today |
| `blocked` | ⚠ | published and **never** read | someone must change something |

The distinction that matters is **stale vs blocked**. A platform having a
bad day and our integration not working look identical in a blank cell,
and only one of them clears by itself. "Never read anything" is the
integration; "read it last week, not since" is usually the feed pausing.

Only `blocked` gets the warning colour and the full paragraph. A triangle
shown every day for something transient is a triangle people learn to
skip — and then it is missing when it matters.

A stored reading ≤3 days old counts as **current**, not as a fallback:
when yesterday's figure is still the right answer, a live read failing is
not a problem worth reporting.

## 37. The rating does both

`/api/market` reads the last stored observation from the database AND
runs the live scrape on every call, then shows whichever it has, live
preferred. So the Apps Script push and the live read are not alternatives
— the live path stays wired and starts working the moment Airbnb stops
refusing us, without anything being switched over.


## 38. The ratings feed is a published CSV, not a POST

Apps Script writes a `🔁 Kaizen Feed` tab twice a day (6am and 6pm) and
publishes it as CSV; `/api/forward` imports it on the first screen load
after each run. Chosen over the POST route because **nothing inbound
means no Cloudflare Access bypass and no token to rotate** — and unlike a
POST body, the sheet is something a person can open when a number looks
wrong. Same mechanism as the cleanings import, which is the one
integration here that worked first try.

`pushRatingsToKaizen()` and `/api/observations` are kept. They are
immediate rather than polled, and cost nothing to leave in place.

**Idempotence is the whole design.** `price_observations` is append-only,
which is right for a reading taken once and wrong for a feed that is
re-read every few hours. Each row carries a `feed_key` of
`unit | window_start | read_at` under a unique index, so re-importing an
unchanged sheet writes nothing. Verified against the live database: first
pass 3 rows, second pass 0.

Twice a day, not hourly: a rating moves over weeks and a thirty-day price
over days, and every run spends the one scraping path that still works.

The import is guarded by a 6-hour staleness check and wrapped in a
try/catch — a page load never pays for an import that would change
nothing, and a feed that is down must cost the ratings, never the
dashboard.

The sheet publishes the stay **total**, labelled as one, and the importer
divides by `Nights`. One place owns that division. This project once read
30-night totals as nightly rates and every comparison was out by a factor
of thirty while looking entirely reasonable.


## 39. Platforms are rows, not columns

`listing_platforms`, keyed `(account_id, unit_id, platform)`. A table
rather than `booking_rating`, `vrbo_rating`, … on another table, so
adding Marriott or a direct portal later is a row instead of a migration
on both sides.

It holds **current state, not a series** — a rating moves over weeks, and
the series already lives in `price_observations`.

**Everything is stored on a 5-point scale.** Booking.com and Expedia
print out of 10; stored raw, an 8.6 sits beside an Airbnb 4.8 in the same
column and reads as the better property. `toFive()` converts once, on the
way in, and **trusts the number over the declared scale** when they
disagree: a 9.2 in a column labelled /5 is a ten-point score in the wrong
column, and halving it keeps a real reading where rejecting it loses one.

Three states, not two: `listed` is **nullable**, because unknown is not
the same as "we checked and it is not there".

Blank feed columns **leave the row alone** rather than overwriting with
null — the sheet not carrying Booking yet must not erase a Booking rating
that arrived some other way.

The feed carries columns for every platform whether or not its scraping
works. An empty column can be filled by hand tomorrow; a missing one
needs a change on both sides first. Blank reads as "not collected",
never as zero.

Verified against the live database: Airbnb 4.87 stays 4.87, Booking 8.6
stores as 4.30, Expedia 9.2 as 4.60, a URL-only platform records as
listed with no rating, and empty ones are untouched.


## 40. Hostaway's rating is never used

Not "incomplete" — **wrong about which property it describes.**

Listings get **recycled** in this portfolio: an id is reused for a
different unit, and Hostaway carries the review count across that reuse.
It also reports reviews that are not visible on the platform at all. An
average that folds it in is therefore confidently wrong, and no amount of
it being "extra data" repairs that.

Ratings come from scraping the live page or they do not come. The feed
importer refuses any column matching `/hostaway|internal/i`, and
`Kaizen.gs` does not put one in the sheet.

Consequence for the UI: a platform reads as confirmed (● and a number)
**only when a rating has actually been scraped**. Publication and rating
are printed as two separate facts — "listed · rating not scraped yet" —
because Hostaway is trustworthy about the first and not about the second,
and one dot cannot honestly carry both.

**Google is dropped** from channels and from the feed. Hostaway exports
to Google Vacation Rentals and reports a URL, but nobody here manages or
prices against that listing, so the row could never be acted on.

Platforms carried: Airbnb, Booking, VRBO, Expedia, Web Portal.


## 41. The 30-night quote, and what it is NOT comparable to

`findNextStay_` in the Apps Script project finds the **first consecutive
run of free nights of at least `STAY_NIGHTS` (30)** inside a 150-day
horizon, and the dashboard prices exactly that window:

| column | is |
|---|---|
| `Check-in` / `Check-out` | the next bookable 30-night stretch |
| `Nights` | 30 |
| `Per Night` | Hostaway's own average over those nights |
| `✅ Airbnb Live` | the guest-facing **total** for that same window |

So the feed's price is the next possible 30-day booking, which is the
question that was asked.

**Hostaway's price is shown, never used as the baseline.** It is biased
the same way its rating is: listings are recycled, and the calendar price
is what we *pushed*, not what a channel ended up displaying. Deriving a
"% above our rate" from it dressed the unreliable number up as the
reference and the scraped one as the deviation — backwards. The scraped
Airbnb price is what a guest actually pays; Hostaway's is labelled as its
own calendar figure and left as context.

**The trap: a nightly figure derived from a 30-night total is not
comparable to a weekend rate.** Airbnb applies the monthly discount
inside that total, so the per-night number already has it baked in. The
card therefore never prints the nightly figure without the stay it came
from — "for the next bookable 30-night stay, from …".

The gap line was wrong and is fixed. It said the difference was "fees and
tax"; on a 30-night quote it is fees and tax **minus** the length-of-stay
discount, and calling it fees alone overstates them by exactly the
discount. Both sides of the comparison are averages over the same stay,
so the figure is meaningful — it just is not only fees.


## 42. The wait has a number on it

A bare "Loading…" says the same thing at three seconds and at thirty.
`src/components/Loading.tsx` shows a percentage, a stage, and a bar.

**The percentage is not invented.** It is measured against how long this
exact call took last time — the API already reports `tookMs`, and the
browser records its own wall-clock figure in `localStorage`, averaged
0.6/0.4 with the previous reading so one slow call does not make every
later bar crawl.

Two rules, both pinned by tests:

* **It never reaches 100% on its own.** Completion is the response
  landing, not a timer expiring. A bar that hits 100% and then waits has
  told the reader something false.
* **It never stalls at a wall.** `1 - e^(-1.6t/est)` reaches ~80% at the
  expected duration and keeps creeping: 88% at 12s, 93% at 15s, 97% at
  20s on a 9s estimate. An overrun looks like a slow finish, which is
  what it is, rather than like a hang. Past 1.6× the estimate it says so
  outright — "Taking longer than usual — 14s so far" — because slower
  than usual is information and a frozen bar is just alarming.

Stages advance **with the bar**, not on their own timer, so the label can
never describe a step the bar has already passed.


## 43. Outcomes close themselves, with no UI

`functions/_lib/outcomes.ts`, run by `/api/cron`. Twelve decisions sat
`pending` forever: a pile of intentions with nothing saying whether any
of it happened. "Record for training" only becomes training when the
outcome is attached, and the outcome can only be read later — which is
exactly why nothing had read it.

A decision resolves as `booked` when every night it was aimed at has
sold, `expired empty` when its window passed, `no open gap` when there
was never a gap to fill. A calendar that cannot be read leaves it
pending: an unreadable calendar is not a decision that failed.

It says what happened, never why. Nothing here can show causation, and
whether the advice was worth following is a question answered by many
rows, not one.

## 44. Alerts: on the change, never on the state

`src/lib/alerts.ts` (pure, tested) and `/api/cron`.

**The rule that decides everything:** a condition that has just begun is
news, one that has just ended is news, one that is simply still true is
**silence**. "Still 0%, tenth straight day" is true, useless, and trains
people to mute the channel — so that when the message that mattered
arrives, it arrives to an audience that stopped reading.

`alert_state` holds one row per `(unit, kind)` with what we last
announced. Resolved rows are **kept**, which is what stops a unit
hovering at the line re-announcing itself every run.

State moves whether or not the send succeeded. A failed send must not
re-announce the same condition on every pass; the failure sits in
`alert_log` where it can be seen.

**A listing is red** when its verdict is overpriced, stuck or unbookable
AND at least $2,000 is still winnable. The exposure floor is what keeps
this an alert rather than a digest — twenty-three units under an
occupancy floor is a dashboard. `early` is explicitly never red: a unit
that books three days out is not in trouble for being empty in week
four, and alerting on it is how a channel earns its mute.

## 45. QUO is staged until somebody decides otherwise

`quo_live` defaults false. The whole path runs — recipients normalised to
E.164, body folded to GSM-7, segments counted, a row written saying what
*would* have gone — and the request is simply not made. It is the only
way to find a three-segment message or an unparseable number without a
phone proving it.

`src/lib/sms.ts` is pure and tested, and exists for one reason: **a
single curly quote drops the segment size from 160 characters to 70 and
triples the bill.** So characters are FOLDED, never stripped — deleting
an em dash runs two sentences together and changes what the message says.

Emoji are matched as **surrogate pairs**. A range like
`[\u1F300-\u1FAFF]` parses as `\u1F30` followed by `0-\u1FAF` and eats
ordinary letters; this project shipped that bug once.

Segment counting accounts for the concatenation header — 153 per part,
not 160 — which is right only when the message is one character over,
which is exactly when someone is relying on it.


## 46. Claims are the only CRUD here, and that is deliberate

Every money table is append-only: an expense happened once, and a
correction is a new row. A **claim is a CASE** — raised, investigated,
refunded, closed — and a table you could only append to would make
"update the status" mean "file it twice".

What never changes is `occurred_on`: when the guest raised it, never when
someone got round to it. Filing a July complaint in September moves it
into the wrong month and quietly flatters July.

**Open cases sort first regardless of age.** A three-month-old open claim
is precisely the one that needs attention, and sorting by date alone
buries it under yesterday's resolved ones. The headline figures are
open count, **weighted severity (1/2/4/8)** — a plain count ranks five
slow-wifi complaints above three midnight lockouts — days the oldest open
case has been waiting, and cost to date.

Closing a claim fills the resolution date rather than leaving it to
whoever remembers; re-opening clears it, so a claim never carries a
resolution date while it is open.

## 47. Units is the first tab

It is where the decisions are made, and the tab that opens is the one
people treat as the product.

The Revenue unit list also gained column labels: it was four money
figures in a row with nothing saying which was which.


## 48. Two clocks, and the trap of sharing one

Ratings now refresh **daily**, prices **three times a day**. The Apps
Script project runs `kaizenScheduledRun` at 6am, 1pm and 8pm: scrape,
then publish the feed. In that order — a feed built from a dashboard
nobody refreshed sends yesterday's numbers with today's timestamp, which
is worse than sending nothing because the far side cannot tell.

**Changing the intervals alone would have made ratings worse.**
`planWork_` computed both ages from `🕑 Last Checked`, which is rewritten
on *every* pass. With an 8-hour price clock and a 24-hour rating clock,
the price pass resets the stamp before the rating clock can ever expire:

```
06:00  both due → rating + price → stamp 06:00
14:00  age 8h   → price only     → stamp 14:00
22:00  age 8h   → price only     → stamp 22:00
        the rating clock never reaches 24 again
```

Ratings would have stopped refreshing entirely once every unit had one.
The old 720-hour default hid it, because 30 days outran the resets.

Fixed with a separate `🕑 Rating Checked` column, stamped **only when a
rating fetch was actually attempted** — stamping it on a price-only pass
would restart the clock without having looked, which is the same bug
wearing a different column. A column that does not exist yet reads as
"never checked", which asks for a fetch: the safe direction.

The old default was justified as "ratings barely move". True for a unit
with 200 reviews; on one with 5, a single new review visibly shifts the
average.

On the Kaizen OS side, the staleness threshold dropped from 3 days to 2.
Three days was chosen for prices, and a month-old rating sat inside it
looking current.


## 49. Roles: two levels, enforced in the middleware

**admin** — everything. **ops** — expenses and claims, nothing else.

Called `admin`, not `owner`: the role is administrative access to the
app, and "owner" reads as ownership of the business, which it is not.

**Hiding a tab is not access control.** Every screen is an endpoint
reachable with a URL and a valid session, so `functions/_lib/roles.ts`
is checked in `functions/api/_middleware.ts` on every request. The tab
list the browser draws comes from the same module via `/api/settings`,
so the two cannot drift — a tab that answers 403 reads as the app being
broken rather than as a permission.

**`mayAccess` is an allow-list, deliberately.** With a deny-list, a route
added next month would be reachable by everyone until somebody
remembered to add it. This way a new route is closed until it is opened.

`/api/settings` returns **nothing** to an ops member beyond their
identity and their tabs: no credential flags, no allow-list, no targets.
None of it is actionable by them, and all of it describes the business
rather than their job.

Lock-out guards, the same shape as before:

* **No member row means admin.** Roles arrived after people did, and a
  migration must not quietly take access away. The allow-list still
  decides whether they get in at all.
* Everyone on the old `allowed_emails` was migrated **as an admin** —
  they had full access a moment earlier.
* Saving a list **with no admin is refused**, not explained afterwards:
  it would leave an account nobody can administer and no screen left to
  fix it.
* The form refuses to save a list that **demotes the person saving it**.
* Adding a member also adds them to the allow-list. A role with no way
  in is a role nobody can use, and two separate chores is how someone
  ends up locked out.


## 50. An archived listing still earned the money it earned

Three different questions, and they had been collapsed into one:

| Question | Who counts |
|---|---|
| **What did we earn?** | every listing, archived and parked included |
| **Who shares this month's bill?** | units live now |
| **What is the target?** | active AND not parked — 22 |

`Revenue` built its dataset from `listings.filter(l => l.active)`. Once
`active` learned about `specialStatus`, the archived listing dropped out
of the dataset entirely — **$91,672 across 68 real reservations, from
January 2025 to August 2026, vanished from every total it belonged in**,
including its own row. 2026 YTD alone was understated by $33,025.

`Dataset.sharedAmong` now separates the second question from the first. A
unit archived last month did not consume this month's internet, and
giving it a share moves cost off the units that did — so revenue counts
everyone and shared costs divide among the live.

The row is labelled `archived` and its light is `off`: an archived unit
cannot chase a target, so it is not judged against one. Its money still
counts; it is simply not a decision.

The general shape of the mistake is worth remembering: **a flag that
answers one question gets reused for a second one it was never about.**
`active` was built to mean "can this take a booking today" and was
standing in for "did this ever exist".


## 51. The primary owner had to be reachable

`is_primary` only ever PRESERVED an existing primary:
`primary ? m.email === primary.email : false`. With an empty members
table — which is what a fresh account has, since `allowed_emails` was
empty and migration 015 had nobody to migrate — nobody could ever become
primary. The protection existed and was unreachable.

Bootstrapped: with no primary yet, the **admin performing the save
becomes it**. The person setting the account up is the one administering
it, and the role can be transferred afterwards.

Worth noting the shape, because it is the third time in this project: a
rule written only for the steady state, with no path into it. The
allow-list had the same gap (empty means allow-all, or nobody could add
themselves) and it was solved the same way — by asking what happens on
the very first run.


## 52. Nothing renders before the role is known

The tab bar drew every tab while `/api/settings` was still in flight, so
an ops account saw Units and Revenue for a moment before they vanished.
A tab that appears and then disappears has already told the reader it
exists.

The flash was the visible half. The rest: `tab` defaulted to `'units'`,
so that screen **mounted for everyone** and fired `/api/forward`, which
answers 403 for ops. The middleware refused it correctly — the request
should never have been made.

Now `tab` starts `null` and the nav renders from `allowed`, which is
`null` until the server answers. Nothing is drawn that might then vanish.

And the failure path **falls back to the narrow set**, not the wide one.
If the role cannot be read, showing every tab would reveal exactly what
the role exists to hide; a wrong guess in the other direction costs an
admin one reload. When a permission check fails, it fails closed — the
same rule as the auth helper and the allow-list.

The "Sync listings" banner is also gated on having a Settings tab: it
told ops accounts to open a screen they cannot reach.


## 53. Cleanings: a cost, with a scope you choose

Lives under **Costs** as a third sub-tab, beside the monthly lines and
the one-offs. It is a cost; a tab of its own implied it was a separate
kind of thing.

The sheet is a forward log — **14 of its 24 rows are cleans that have not
happened**. Three scopes, never blended:

| scope | is | for |
|---|---|---|
| `done` (default) | past and today | what cleaning **cost** |
| `scheduled` | after today | what is **committed** — projections |
| `all` | both | the full commitment |

The default is `done` because it is the only one that is a fact. The
headline label changes with the scope — **"Paid out" / "Committed" /
"Paid + committed"** — because the number means something different.
Calling committed work "paid out" would be the whole mistake in one word.

The cut is in the SQL, so the totals and the rows beneath them come from
one query and cannot disagree. Each view says what it is **not** showing,
with a link across, so a filtered table never reads as an empty one.

**A blank price is "not priced", never zero.** Rows without a figure
("Not needed", "TBD") are counted as cleans and left out of the money —
4 of the 10 current rows. Treating them as zero would report the period
as cheaper than it was, and the screen says how many are missing.

Read-only, deliberately. The sheet is where this is maintained, daily, by
the people doing the work; a second place to edit it would be a second
version of the truth. Rows are upserted on the reservation id, so
re-reading corrects a clean rather than duplicating it — a price filled
in later updates the row.

Ops can see this tab: it is their own work, and the money in it is cost
data they already record.


## 54. An empty string is not "no filter" for a date column

`AND (${from} = '' OR checkout_on >= ${from})` failed the whole query
with `invalid input syntax for type date: ""`. Postgres coerces the
parameter to DATE because of the comparison against `checkout_on`, and
it does that **before** the OR can short-circuit. The guard that was
supposed to make the filter optional is what broke it.

A filter meaning "no filter" has to be **absent**, not blank:
`${from}::date IS NULL OR checkout_on >= ${from}::date`, with `null`
passed rather than `''`.

The same pattern is in `/api/pricing` and the cleanings import — worth
checking any query where an optional parameter is compared against a
typed column.

## 55. A failed load must not look like a demotion

§52 made the tab list fail closed to the ops set. Correct as a security
choice, wrong as a message: an admin whose `/api/settings` call failed
lost Units, Revenue and Settings with no explanation, which reads as
*"someone changed my access"* rather than *"the request failed"*.

It still fails closed — **no** tabs are drawn, which is narrower than the
ops set — but it says so, and says it is a load failure rather than a
permission change. Failing closed and failing silently are different
decisions, and only the first one was intended.


## 56. The cleanings sheet refreshes itself

Read on the way into `/api/cleaning-log` when the last import is more
than three hours old. The sheet is edited daily by the people doing the
work, so anything older is behind — and asking someone to remember to
press *Pull* is how a screen ends up quietly showing last week.

Guarded by age, so opening the tab twice costs one fetch, and wrapped, so
a sheet that is down costs the refresh and never the view. The button
stays for the first pull and for "it should have updated by now".

`functions/_lib/cleanings-import.ts` is the single implementation, used
by the manual endpoint and the automatic path. Two implementations of an
import is two sets of rules about what a blank price means, and they
drift.

Verified against the live sheet: 24 rows, 24 logged, 10 units rated, no
unmatched names — and a second pass logs 24 with 24 still in the table,
so re-reading corrects rather than duplicates.

**Ops can see it.** It is their own work, the money in it is cost data
they already record, and it sits inside Costs which they already have.


## 57. "Not needed" is not a cleaner, and the notes are not about cleaning

Two readings of that sheet were wrong.

**The cleaner column carries two different things**: who is doing it, and
that nobody is. `🚫 Not needed` and `❓ TBD` were appearing in the
by-cleaner breakdown as though they were people, and both counted as
cleans. `readAssignment()` now splits them into `assigned` / `tbd` /
`not_needed`, matching **on the words, not the emoji** — the emoji is
decoration somebody may drop, and a match depending on it would silently
stop working the day they did.

The three are not interchangeable: `tbd` is work that will happen with no
name on it yet, `not_needed` is work that will not happen.

**A stay that needed no clean is not a clean.** On the live sheet that is
3 of 10 in the current window — the headline said 10 and should say 7,
and the average cost per clean was understated by 30%. They are held out
of every figure and reported on their own line.

**The Notes column is about the RESERVATION** — "reservation cancelled",
"unpaid extension", "guest extending" — not remarks on the work. Renamed
`reservation_note` so nothing reads it as a comment on the cleaning.

Filter by cleaner is on the server, and the list offered contains **real
cleaners only**: Michelle 7, Karina and Marvin 5, Veronica 3.


## 58. A calendar, for reconciling invoices

Cleanings has a **Calendar** view beside the list. It exists for one job:
a cleaner sends a total for September and the question is which days that
covers and whether the count matches. A list sorted by date can be
counted by hand; a calendar is checked at a glance, and **a missing
Tuesday is a hole rather than an absence you have to notice**.

Three decisions follow from that job:

* It asks for **one closed month**. A window open at either end cannot be
  reconciled against an invoice that covers exactly one.
* It **ignores the done/scheduled scope**. A September invoice includes
  cleans after today if today is in September.
* **"No clean needed" is excluded from the total** and shown on the day
  anyway. It is not on the invoice, so it must not be in the figure being
  checked against one — but it explains a gap instead of leaving one
  unexplained.

Monday-first, because a cleaning week is a working week and Sunday in the
first column splits it across two rows.

Live, with the cleaner filter: Michelle 7 cleans $290, Karina and Marvin
5 cleans $545, Veronica 3 cleans $600 — September total $1,435 over 21
cleans plus 3 that needed none.

**Still open:** the owner wants to restructure the sheet itself (the
notes column mixes reservation remarks with cleaning, and the cleaner
column carries statuses). He has the Apps Script project id for it. Ask
before changing that sheet — his team edits it daily.


## 59. A weekly invoice cannot date a clean — this caused real duplicates

**The bug, and it was mine.** The first version of the parser also wrote
out the invoice line items, dated to the invoice day. The invoices are
WEEKLY: a unit cleaned three times in a week appears three times on one
invoice, and dating all three to the invoice day turns three real cleans
into three rows on the same day. Imported into the sheet, those 113 rows
double- and triple-counted against the 65 properly dated ones.

`whatsapp-cleanings.mjs` now writes **one file** — `cleanings.csv`, with
date, unit, deep, cleaner — containing only events it could read a real
date for, deduplicated on unit and day. The invoices are still read, but
only for the deep flag and the summary. Nothing dated by them is written.

A clean is marked deep because somebody named a deep for that unit on that
day, not because the unit has ever had one. Scheduling messages that say
"for tomorrow" shift the date by a day, or every scheduled deep lands one
day early. The summary prints how many deeps the invoices show against how
many could be dated — 20 against 8 — so the gap is visible rather than
guessed at.

## 59-0. Most cleans are photos and no words

Detection was finding **fewer than a quarter** of the invoiced cleans — 30
against Karina & Marvin's 128 invoice lines. The reason is the shape of
the chat: thirty photos, no caption, and the office replying "Thanks".
That clean happened and was billed, and in text it left nothing.

So a **burst of four or more photos** from the crew counts. In a chat named
after one property the unit is not in doubt. In a shared chat a burst only
counts if that person named exactly one unit that day — two names is a
guess, and a guess is what put Concord on days nobody cleaned it.

56 verified rows became **117**: Michelle 24 → 70, Karina & Marvin 30 → 45.
Karina & Marvin stay short of their 128 because most of their work is in
the shared chat on days they name several units at once.

The signal is "the crew was at this property that day", which is not
identical to "they cleaned it" — 21 April at Preston was 177 photos of
damage for a claim, taken while they were there cleaning. Close enough to
be useful, not so close it should be paid from.

**Michelle's receipt links are a dead end.** There is exactly one Square
link in six months of chat, it is an `invtmp:` draft from April, and the
page is a JavaScript shell with no invoice data in it.

## 59a. A unit mentioned is not a unit cleaned

Three of the four Concord rows were wrong, and each in a different way:

* `"Tuesday to concord"` — she is saying she will GO on Tuesday.
* `"For concord is also no sheets ready"` — what is ready is **sheets**,
  and the sentence is a negation.
* `"...both houses are ready just the duvets taken from quest to concord"`
  — a sentence about neither, picking whichever name came first.

So every rule now asks the same question: **is this unit the SUBJECT of a
statement that the work is done?** The unit has to open the clause for
`ready`; the caption has to BE the name, with no verb, preposition or
weekday anywhere; negations and questions are out.

**And WhatsApp writes curly apostrophes.** `today'?s` does not match
`today’s`, which was silently dropping real scheduling messages — the same
class of bug as matching emoji by code range. Text is flattened on the way
in; scheduled cleans went from 21 to 29 and the missing 12 September
Concord clean came back.

Concord now has exactly its two real cleans.

## 59b. The WhatsApp chats are two different records, not one

`scripts/whatsapp-cleanings.mjs` reads the crew chat exports. 3,741
messages, of which **11,495 of 16,600 lines were `<Multimedia omitido>`** —
69% of the file is stripped photos.

**The invoices and the chatter answer different questions and are not
interchangeable.** The weekly invoices carry unit + price together and are
the only authority on cost, but being weekly they never say which day. The
chatter carries unit + date — "Napa ready", a photo batch captioned
"2349" — and is the only authority on when. So the script builds a rate
card from the invoices and applies it to the dated events, and every row
says which of the two it came from.

**Rates are keyed by unit AND cleaner.** CL1250 is $35 from one crew and
$70 from the other; a rate not tied to a vendor is the midpoint of two real
prices and equals neither. This is why the sheet and the chat disagreed on
6 of 9 overlapping units — they are quoting different vendors.

**All 113 invoice line items are Karina & Marvin.** Michelle never invoices
in these chats, so her 27 dated cleanings come out with an empty price —
her rates live in the Google Sheet. An empty cell, not a borrowed one.

Evidence is ranked, never merged: `ready` (the crew said so) > `photos` (a
bare unit name captioning a finished batch) > `scheduled` (the office named
the day's work — dated, but a plan). Only crew messages count as `ready`,
because the office writes "is 2462 ready?", which is a question.

Two invoice lines read `2472` and `2482` at $110 — no such units, and $110
is CL2462's exact rate. Flagged as probable typos in `unresolved.txt` with
the suggestion; **not** silently rewritten.


## 60. A new column with a default does not fix the rows already there

Migration 019 added `assignment` with `DEFAULT 'assigned'` and stopped. A
default describes rows written **after** it — the 24 rows already in
`cleanings` kept their raw text and were labelled as though a person had
done them, so "TBD" and "Not needed" went on appearing in the by-cleaner
filter as if they were people. The importer was fixed; the data was not.

Migration 020 re-reads them, on the words rather than the emoji, same as
`readAssignment`. **Adding a column and backfilling it are two jobs, and
only doing the first means the fix applies to data nobody has imported
yet.**

## 61. Cleanings: free dates, and several cleaners at once

**Dates.** The presets are shortcuts that write the same `from`/`to` the
custom pickers do, and the table only ever reads those two. A preset that
took a different path from a typed date would eventually disagree with it.
Typing a date clears the preset rather than fighting it.

**Cleaners are multi-select.** "Michelle and Veronica" was impossible to
ask with a single-value filter. `Everyone` is the *empty* selection rather
than a chip of its own, so there is one state and not two that can
disagree about who is showing. Verified: Michelle 7 + Veronica 3 = 10
together, $290 + $600 = $890.

**Unassigned and "no clean needed" are OFF by default.** They are states,
not people, and a default view that folds them in answers "who cleaned
what" with rows where the answer is nobody. They sit apart from the
cleaner chips and are one click away, never silently included — and their
counts are taken over the whole table, so a chip that is switched off can
still say how much it is holding back.

Live: 15 rows by default, 21 with Unassigned, 18 with No-clean-needed, 24
with both — which is the whole table.

The scheduled scope still drops the dates rather than inverting them —
work ahead of today cannot be in a backward window.


## 62. The cleanings tab was slow because of one row at a time

`importCleanings` wrote **one INSERT per clean**, awaited in sequence. At
24 rows nobody noticed; the sheet is now **202**, so that is 202 HTTP round
trips to Postgres and **25 seconds**, paid in full by whoever happens to
open the tab when the three-hour cache expires.

Rewritten as a single `INSERT … SELECT FROM unnest(...)` with one array per
column, and the per-unit rate updates as a single `UPDATE … FROM unnest`.
**25,000 ms → 1,444 ms**, and most of what is left is fetching the CSV.

The endpoint's four independent queries now run together rather than one
after another: **923 ms → 335 ms**. The database never cared in which
order it answered them.

**The visible symptom was not slowness, it was wrongness.** With no
loading state the old rows stayed on screen, so a filter chip reading
"Michelle" sat above a table still showing everyone — which looks exactly
like a broken filter. In flight the panel now dims and says so, and
pointer events are off so a second click cannot race the first.

The reservation-note column is gone from the table; it was about the
booking, never the cleaning.

`cleanings_sheet_url` holds the editing link, separately from the
published-CSV link the importer reads — one is a page a person opens, the
other is a file download, and the button has to go where the work is done.


## 63. The daily file and the Data Repository, inside Kaizen OS

Two Apps Script projects the team already uses every day are now read
from here: the **daily file** (the operations sheet — `../cliente-gas`)
as the **Operations** tab, and the **Data Repository**
(`../data-repository`) as the **Repository** tab. The price monitor is
deliberately not part of this.

**Both stay where they are maintained, and both are read-only here.** The
daily file is where the team decides who cleans and what it pays, and it
is what pushes those decisions into the Hostaway calendar; the repository
has the validation, Drive folders and audit stamps that make an edit
safe. A second place to edit either would be a second version of the
truth — and an edit made here would reach neither Hostaway nor Drive.
Every screen links back to the source for the change itself.

### Operations = Hostaway + the daily file's logs, never its Main tab

Main is a view the sheet redraws on every refresh: day bars and a banner
between rows, dates printed without a year, the reservation id kept in a
cell NOTE that a CSV export drops. Parsing it would be parsing a picture
of a table. So the board is rebuilt from what each source owns:

| from | what |
|---|---|
| Hostaway, live | the stays: dates, guest, value, the next booking after each checkout |
| Cleanings Log (`cleanings`, already imported) | the sheet's decisions: cleaner, pay, deep, checkout time, beds |
| Notes Log (published CSV) | check-in / check-out notes — last row per (reservation, kind) |
| Inspection Log (published CSV) | done vs scheduled inspections |
| `_Settings` (published CSV, optional) | thresholds, roster, both rate cards |

**Nothing is re-decided.** The tier rule lives in the sheet; a copy here
would be a second answer the first time the two disagreed. What IS
computed (`src/lib/operations.ts`, tested) is what the sheet computes from
Hostaway alone — next booking, gap, long vacancy, inspection flags —
ported rule for rule from `03 MainSheet` / `07 Inspections`, including
"the monthly flag lands on the first turnover in the window, not every
one" and "a scheduled inspection is not a done one".

**A checkout the daily file has not seen yet says so** — "not in the daily
file yet" — rather than being given a cleaner. It means the sheet has not
been refreshed since that booking; nothing here assigns one.

**"Today" is New York's**, the sheet's own manifest zone (`todayIn`). UTC
rolls to tomorrow at 8pm and would drop the evening from the board.

**No Inspection Log, no "overdue".** Without it every unit reads "never
inspected" — sixteen false flags on the first live run. Now only the rule
that needs no history (a big booking next) fires, and the Inspections view
says the log is not readable.

**Every source reports its own state** at the top of the tab. A tab that
is not published and a tab with nothing in it look identical on a board.

**Ops sees it without booking values.** The day's work is theirs, so the
route is on their list; totals, next-booking values and "arriving" are
zeroed server-side (§49), and a value-triggered inspection says "a
high-value stay" instead of the figure. Cleaner pay stays — cost data they
already record.

**Speed.** The account-wide reservation pull (`fetchAllReservations`)
took 16.7 s for a board that needs weeks. `fetchReservationsArriving`
asks Hostaway with `arrivalStartDate`/`arrivalEndDate` — the filter the
daily file has always used on this account — and still clamps locally.
Verified to produce the identical board; ~9–16 s end to end, dominated by
Hostaway. Stage timings come back in the response (`timings`).

### The Cleanings Log header went blank — and the import said ok

Found while building this, on the live sheet: the published Cleanings Log
header row is empty except `Res ID`. Every lookup by name missed, every
row was skipped for having no unit, and `importCleanings` still returned
ok with 0 logged — so **the Cleanings tab has been frozen since
2026-09-18 22:13 UTC** with nothing saying so.

`readCleaningsLog()` now recognises that exact shape (twelve columns, the
last still `Res ID`, no `Unit` anywhere) and reads it by the log's fixed
order, which the daily file's own README promises never changes — and
returns a warning asking for the headers to be restored. Any other
headerless shape is not guessed at. And an import that reads rows but
logs none is now a failure, not a quiet success.

The header should still be restored in the sheet. Not done from here:
ask before touching that sheet (§58).

### Repository = its own JSON API, allow-listed, from the server

The repository's API deployment (Execute as: Me, key-protected) is called
from `functions/_lib/repository.ts` with an allow-list of read actions:
`meta`, `list`, `get`, `docs.list`, `reveal`. Anything else is refused
before a request leaves. POST, never GET: a key in a URL ends up in logs.
Apps Script answers a POST with a 302 to a one-time URL; `fetch` follows
it as a GET, which is what that URL expects (exercised against a stand-in
server with the same behaviour — the real key was not available).

Structure is never known in advance: sections, tables and columns come
from `meta`, as the repository builds its own forms.

**Secrets arrive masked** — the repository masks them itself — so search
can never match a password. `/api/repository-reveal` is its own path so
the role rule stays a plain path rule: admin only, checked in the
middleware and again in the route. **The reveal is written to
`repo_reveals` before it is fetched**, because the API runs as the
repository's owner and its own log would record every Kaizen reveal under
one name. The value masks itself again after 30 s, the repository's rule.

The link and key are verified together before either is stored (the
Hostaway rule), and changing the link demands the key again so a wrong
link cannot sit behind a "connected" label.

### Setup a human has to do

1. `npm run migrate` (022) on production.
2. Daily file → File → Share → Publish to web → CSV for **Notes Log**,
   **Inspection Log** and (optionally) **_Settings**; paste into Settings →
   Daily file. `_Settings` is a hidden sheet — whether Publish to web
   offers it has not been verified.
3. Repository: in its Apps Script editor run `showApiKey()`; paste the API
   deployment's `/exec` link and the key into Settings → Data Repository.
4. Restore the Cleanings Log header row in the daily file.

Guest-portal links on Main are HYPERLINK formulas, so a published CSV
carries the 🌐 label, never the access token. Only the logs are published
anyway.


## 64. Kaizen runs operations; the daily file becomes an archive

§63 read the daily file. The owner's decision (2026-09-25): **Kaizen OS
manages everything, not only shows it.** Postgres stays the database —
Google Sheets as a database behind an app means an HTTP call per read,
per-minute quotas and no transactions, and would have meant rewriting
everything already on Postgres. **Drive holds files; a Sheet becomes a
read-only mirror Kaizen writes** (backup people can open, plus a Spanish
tab per cleaner, which is how the crew keeps seeing its work).

**What moved in** (migration 023, `functions/_lib/ops.ts`,
`src/lib/operations.ts`):

| was, in the sheet | is, in Kaizen |
|---|---|
| Settings → Cleaners, Rules | `cleaners` (roster, both rate cards), `accounts.ops_rules`, `extra_inspectors` — Operations → Setup |
| the tier rule, deep rule, urgency | `assign()`, `rateFor()`, `sameGuest()` — ported rule for rule, tested |
| hand edits on Main | `turnover_overrides` — one row per stay; NULL = the rule decides |
| Notes Log | `stay_notes`, append-only, a change is a row |
| Inspection Log, auto-schedule | `inspections` (a row with no result is a plan), `proposeInspections()` |
| Cleanings Log | `cleanings`, `source = 'kaizen'` |
| Host Note push | `pushHostNotes()` → `host_note_pushes`, every attempt logged |

**Shadow, then live.** `accounts.ops_mode` starts `shadow`: Kaizen decides
beside the sheet and shows both on every row; nothing leaves Kaizen. Going
live refuses without an explicit "the sheet no longer writes to Hostaway"
— two writers on one Host Note is the state this exists to prevent.

**The day it flips, nothing changes under anyone.** Every checkout where
the sheet decided differently from Kaizen's rule becomes an override
marked `daily file (cutover)`. Verified on a Neon branch against live
data: 6 adopted, then 15 of 15 shared checkouts agree on cleaner, pay and
deep.

**What shadow mode found on the first real run.** Rate cards match the
code's to the dollar (15 of 15 prices). Assignments do NOT follow the
tier rule: every P2 unit went to Veronica and every CL unit to Michelle
regardless of the next booking's value. Either the live thresholds in the
sheet's hidden `_Settings` differ, or the team assigns by building by
hand. The cutover keeps those choices; whether the RULE should become
"by building" is a question for the owner, not something to encode by
guessing.

**One writer per record, enforced in code, not in a procedure:**
- `importCleanings` refuses in live mode — the Costs → Cleanings tab
  auto-imports every three hours and would otherwise write the sheet's
  stale decisions over Kaizen's.
- In shadow the import reclaims rows (`source = 'sheet'`): whoever decides
  owns the row. Found by testing live → shadow: rows Kaizen had written
  read as "not in the daily file" and the comparison agreed with
  everything.
- The per-unit cleaning cost (median of standard cleans, §18a) is now
  `refreshCleaningRates()` over the record itself, since the import that
  computed it no longer runs.

**The Host Note.** Read on real reservations before anything writes to it
(read-only): the sheet writes `Check-out 10:00 AM · Cleaner: Michelle`,
the same line shape Kaizen owns, so `mergeHostNote()` replaces it in place
and keeps anything typed by hand. Kaizen spells `❓ TBD` and
`🚫 Not needed` exactly as the sheet did, so on cutover day a note that
says the same thing reads as unchanged instead of being rewritten across
the calendar. A push only happens when OUR block changed since the last
successful one; edits push after the response (`waitUntil`), the cron pass
catches the rest and retries failures. Writes are verified by reading the
note back.

**Roles.** Ops run the day: `/api/turnover`, `/api/inspections`. Roster,
pay, rules and the live switch (`/api/ops-settings`) are admin only.

**Still to build:** the Sheets mirror and Drive backup (needs a Google
service account — a human step), guest documents into Drive, and the
Repository moving into Postgres (needs the repository's API key for the
one-time export).


## 65. Roles are sets of permissions, defined in Settings

Two fixed roles stopped fitting: some people need more than ops and less
than admin, and the owner wants almost everyone to be able to read the
repository's passwords while almost nobody needs the Hostaway key.

`functions/_lib/roles.ts` now lists **permissions** — each one owning the
routes it opens and, where it draws a screen, its tab — and a **role** is
a named set of them in the `roles` table (migration 024), edited in
Settings → Roles as a grid (permissions down, roles across, because the
question is always a comparison). `admin` holds `*` and is fixed.

Seeded: **admin**; **manager** — everything except Settings; **ops** —
what it had plus *reveal passwords*, per the owner. `money` is a
permission with no route: it decides whether /api/operations carries
booking values.

Unchanged, on purpose:
- Still an **allow-list**: a route is reachable only by being listed
  under a permission, so a new route is closed to all but admin.
- **No member row = admin** (§49); a member whose role row cannot be read
  gets **nothing** — fails closed.
- `members.role` is a **foreign key** to `roles`, so a role someone holds
  cannot be deleted, and the save validates roles before it deletes the
  old list (the members save is delete-then-insert).
- Role edits go to `member_audit` beside grants and removals — changing a
  role is a wholesale grant.

Verified against a branch: ops, manager and a custom "Accounting" role
each reach exactly their routes through the middleware; ops sees the
board without booking values, manager with them.

The daily file's live settings (from the owner's screenshots,
2026-09-25) are in production: roster and both rate cards, and the rules
— note **next-booking horizon 10 days, long vacancy 7 days**, not the
code defaults. With them, 9 of 15 shared checkouts still differ in the
same six ways: the team assigns P2 → Veronica and CL → Michelle by hand.


## 66. The Repository is edited here — its Sheet stays the database (superseded by §71)

The owner: the Repository tab should be the Data Repository itself, not a
viewer that sends people elsewhere. So records, documents and structure
are edited in Kaizen, through the repository's own API, and the
repository's web app is no longer needed day to day (the "link people
open" setting is gone).

**Why its Sheet stays the database, when operations moved to Postgres
(§64):** here the owner's instinct — Sheets as the database, Drive as the
files — fits. Tens of records, a few writes a day, and an engine that
already validates, builds each record's Drive folders and encrypts
secrets. And uploads go through that engine, so files reach Drive without
the Google service account the rest of the Drive work is waiting on.

Three permission levels (roles.ts, migration 025): `repository` reads,
`repository.edit` changes records and documents, `repository.structure`
changes sections/tables/columns. Seeded: ops edit, manager both.

**Left out on purpose** (`functions/_lib/repository.ts`, per-permission
allow-lists): deleting a whole section, hard-deleting rows, users (access
is Kaizen's roles), imports. Deleting a column IS offered, as the
repository's own app did, but it erases the column's values from the
sheet, so the route demands the column's name typed back (the sheet's
version history is the undo). Archiving a table hides its sheet and moves
its folder to _Archive, same typed confirmation. Deleting a record
archives its folder; deleting a document sends it to Drive's trash.

**The mask rule.** The API returns secrets as `••••••••`, and its engine
encrypts whatever it is given. A form that echoed an unchanged secret
would replace the real password with an encrypted mask — silently and
permanently. `/api/repository-edit` refuses any value that is all mask
characters; the UI only ever sends the one field that changed, and a
secret is SET from an empty field, never edited in place.

**Who did it.** The API runs as the repository's owner, so its
`updated_by` stamps name the owner for every Kaizen edit. `repo_audit`
records the real person (secret values never — only that one changed),
and every call carries `actor`, which the repository ignores today and
can use once its `currentUser_()` reads it.

**Found on connecting:** in the Units tables, door codes, lockbox, admin /
backup / cleaner codes and Wi-Fi passwords are text, number or dropdown
columns — stored in plain text, visible to anyone the sheet is shared
with, never logged. Only Login → Tools → password is a `secret`. A
column's type cannot become `secret` in place; the fix is a new secret
column and a copy of the values, then the old column removed in the
repository's editor.

**Connecting required the API deployment's access to be "Anyone"**: with
"Anyone with Google account" a POST gets a 401 HTML page. `repoCall`
names that case and its fix.

Verified against a stand-in with the engine's behaviour (redirect,
validation, encrypt-whatever-is-given): edits, the mask refusal, a
dropdown's validation, setting a secret, create, upload, structure, the
refusal of `columns.delete`, per-role access, and the audit trail. Writes
were not exercised against the real repository — the first real edit is
the owner's to make.


### The screen, redesigned from the repository's own app (2026-09-25)

The first version was a form stack: text cursor on every cell, a
three-line address per row, structure behind a "Columns" button, files
only inside an opened record. The owner found it unpleasant, and the
repository's own app had solved exactly this. What was taken from it:

- **The grid is the workspace.** One-line, 40px rows clipped with an
  ellipsis; sticky header and sticky ID + name columns, because 38
  columns only read next to the name they belong to. Links show their
  host (`↗ docs.google.com`), full URL on hover.
- **Everything in place.** A pointer (not a caret) on what can change;
  click a cell to edit it; dropdowns open a picker that filters and, for
  structure roles, adds the typed value as an option; long text opens a
  larger editor; checkboxes toggle.
- **Structure lives on the header.** Each column's ▾ menu: rename, edit
  options, change type (saying what happens to the values first), move,
  delete. The "+" after the last column adds one. Headers drag to reorder.
- **Documents are visible in the grid** — file glyphs and a count per
  record, loaded one call per column (`docs.batch`) — and a click opens
  the list with a drop zone and new Google Doc / Sheet.
- **Creating is typing** in the empty last row.
- **The record opens BESIDE the grid** (§22), not over it; below 1100px
  it becomes a side sheet.
- Optimistic saves with a toast; a refused save restores the old value
  and says why. `/` searches, Escape closes. The table re-reads itself
  every minute, but never under someone editing or with a menu open.


## 67. Home: the day at a glance

The first tab, for everyone (`tabsFor` always leads with `home`; it opens
no route of its own). Four questions in the order they are acted on:

1. **Cleanings today** — the Operations board's departure rows: time,
   unit, cleaner or ▲ unassigned, pay, same-day / deep / inspection flags.
2. **Check-ins today** — guest, nights, and whether the unit is ready
   (who cleaned it today, "no departure today", or ▲ clean not assigned).
3. **Units in red** — the Units screen's own rule, extracted to
   `src/lib/verdicts.ts` (`diagnose`, `readPortfolio`, `redUnits`, tested)
   so the two screens can never disagree: a verdict with tone `bad`
   (priced above what it earns, or not moving) on a live unit, most money
   at stake first. The alert pass stays stricter (§44: $2,000 at stake) —
   a screen may show more than a phone should buzz for.
4. **Coming up** — inspections scheduled in the next 7 days (and any the
   board flags today that nobody has scheduled), one-off expenses dated in
   the next 14, open claims oldest-waiting first.

Nothing is recomputed differently from the screen it summarises; every
block links to that screen. Each block loads on its own — the red read
sweeps every calendar and is the slow one, and the day's cleanings must
not wait for it. A role asks only for what it may see; booking values
follow the `money` permission.


## 68. State on 2026-09-25 — read this before touching operations

- **Production is in `ops_mode = 'live'` since 2026-09-25 06:01 UTC**
  (6 decisions adopted from the sheet as overrides). No record says who
  switched it; the Setup screen is the only path. **Kaizen has made 0
  Host Note writes so far** — they happen on a turnover edit or a cron
  pass. Before either: confirm the daily file's automatic Hostaway push is
  off (🏠 Kaizen → 🚫 Disable automatic Hostaway push). If it is not,
  switch back to shadow in Operations → Setup.
- The Cleanings Log import refuses in live mode; cleanings are recorded by
  Kaizen (`source = 'kaizen'`).
- Roster, both rate cards and the rules are the daily file's live values
  (horizon 10 days, long vacancy 7 days), from the owner's screenshots.
- No scheduler calls `/api/cron` yet (no GitHub Action). Until one does,
  Host Notes change only when someone edits a stay in Kaizen.
- Repository: connected (API deployment set to "Anyone"); read and
  write from Kaizen, not yet written to by a real edit.
- Still to build: the Sheets mirror with the crew's Spanish tabs and the
  Drive backup (needs a Google service account), guest documents into
  Drive, crew cleaning sessions (evaluated in chat, not built).
- The Cleanings Log header row is blank in the live sheet (read by column
  order, §63); restore it before anyone relies on the sheet as archive.


## 69. Faster, and still live: ask Hostaway only for the dates on screen

The owner's rule (2026-09-25): **no cache of data** — every figure is
asked of Hostaway at the moment it is shown — and **all history stays one
date change away**. Within that rule, three changes, each measured on this
account:

**1. Only the stays that touch the dates on screen.**
`fetchReservationsTouching(from, to)` sends Hostaway
`departureStartDate=from & arrivalEndDate=to` — exactly the overlap test
the account-wide pull applied locally, and still clamped locally so an
ignored filter can only make it slow, never wrong. Verified identical to
the full pull in six windows (a single day, a month, a year, all
history): same reservation ids, no extra, none missing.

| screen | asked for |
|---|---|
| Revenue | the selected range only; **default "Last 30 days"**; a new range is a new live request, sent once the range stops moving |
| Operations / Home | stays still in the building today or arriving within the board + 45 days (`NEXT_STAY_LOOKAHEAD`); "nothing booked" now says *through which date* |
| Units, cron alerts, AI suggestions | `fetchStudyReservations`: the window, the 90 days before it, and anything with activity in the last 30 days (`latestActivityStart`) |

Consequences, stated rather than hidden:
- **Lead time** is the median over recent stays (last 90 days + the
  window), not two years — how a unit books now.
- **AI suggestions' peer rate** is the peers' recent average, not a
  two-year one.
- **"Gone quiet"** (no booking for 21+ days) is judged on real activity
  from the last 30 days; beyond that the signal still fires, and the day
  count shown can read longer than the truth.
- Units' red list was compared before and after on live data: the same
  eight units.

Hostaway ignores a booking-date filter (`reservationDateStart` returns
all 2,050 rows) but honours `latestActivityStart`.

**2. Small pages, side by side.** Hostaway's time grows with rows per page
but pages run concurrently: one page of 500 took 3.9 s, seven pages of 100
together 1.4 s. `PAGE = 100`, eight at a time. The year's reservations
went from ~7.6 s to ~3.0 s. And a page that still fails after retries now
**fails the request** — it used to be swallowed as an empty page, which
silently returned part of the reservations.

**3. The Hostaway token is kept** (migration 026). Every request was
buying a new one first — 1.5–2 s, for a token valid 731 days. It is a
credential, not data, so keeping it cannot make a figure stale: stored
encrypted per account, cleared with a new API key, renewed and the call
retried once if Hostaway refuses it; concurrent requests share one
renewal; the in-memory copy is per account (it was module-wide, which
would hand one tenant's token to another). `hostaway.test.ts` pins it.

`fetchAllReservations` and `fetchReservationsArriving` are removed;
`LEDGER_BACK_DAYS` / `LEDGER_FWD_DAYS` are gone. Measured from a
development machine in Colombia (production runs nearer both Hostaway and
Neon): Revenue 30 days ~4 s (was ~12–20 s, whole history every time),
Operations ~3–4 s (was 10–16 s), Units ~6 s (was 15–20 s). What remains is
Hostaway answering — listings alone vary 0.8–6 s.

**Not done, and worth a click:** Cloudflare → the Pages project →
Settings → Functions → Placement → **Smart**, so functions run near
Hostaway and Neon rather than near the visitor. No code change.


## 70. The cleanings record, fit to pay from — and its calendar moved to Operations

Checked on live data (2026-09-25), the record would have paid **$2,940**
for 22 rows that were not cleans:

| cause | rows | now |
|---|---|---|
| history lines captured twice (same unit, day, price) | 17 | excluded — the daily file's own folding rule (§ its README) |
| a history line that is the same clean as a reservation's row | 1 | excluded; the reservation's row wins |
| bookings cancelled in Hostaway, still "paid" | 3 | excluded, restored if the booking returns |
| an iCal block ending inside a real stay the same day (Kingsford Home, 22 Sep: $200 + $350 for one checkout) | 1 | excluded — one unit, one day, one clean |

Rules (`src/lib/operations.ts` `oneCleanPerUnitDay`; `functions/_lib/ops.ts`
`recordCleanings`, `reconcileRecent`; migration 027):

- **Excluded, never deleted.** `void_reason` says why; every total, the
  calendar and the per-unit rate read `void_reason IS NULL`; the excluded
  rows are listed beside them. A record you can only see the corrected
  version of cannot be checked against an invoice.
- **One unit, one day, one clean.** Several departures from one unit on
  one day: the clean belongs to the real guest stay (not an iCal block,
  then higher value, then longer), the others read "no clean needed" with
  the reservation that owns it. A person's choice still wins.
- **The past is frozen.** A row whose checkout has passed is never
  rewritten by the recorder — a rate changed today does not reprice last
  week.
- **Who decided** is on every row (`decided_by`: rule, override:<email>,
  daily file, history) and shown in Costs → Cleanings.
- **The record follows an edit at once** (the turnover route records in
  the background), and the daily pass reconciles the last 45 days against
  Hostaway: cancellations, moved checkouts, same-day doubles.
- The remaining ambiguity is left counted and named: two history rows,
  same unit and day, DIFFERENT cleaners (invoice vs chat sighting) — one
  clean or two cannot be told; neither changes the money.

**The calendar moved** from Costs → Cleanings to **Operations → Calendar**:
which day each unit was cleaned, and by whom, is the day's work. Costs
keeps the cost view over a range. `/api/cleaning-log` GET is now also
under the `operations` permission.

**Archived listings take no Host Note.** Hostaway answers 403 ("You can't
perform this action for an archived listing"). Found live: three failed
writes for one edited stay on the archived listing. Kaizen no longer
tries, the editor says the change stays in Kaizen, and those refusals are
not counted as failures in the live banner.

## 71. The Repository is native — the old project is kept as an idea, not a dependency

**Why.** §66 read and wrote the repository through its Apps Script API.
Measured: 11 s for the structure alone, 10 s to list a table of 21
records, and failures under load — one table took six minutes of retries
to read during the move. Every screen paid that on every open. The
repository's IDEA is what was worth keeping; the live link was not.

**What moved into Postgres** (migration 028):

- `repo_sections` → `repo_tables` → `repo_columns`: structure is still
  DATA, shaped by an admin from the screen (roles: `repository.structure`),
  never by a migration.
- `repo_records`: one row per record, values in one JSONB object keyed by
  column; `seq` numbers the IDs (`ROW-0001`), archived records included,
  so an ID is never reused. Deleting a record ARCHIVES it.
- `repo_secrets`: apart from every other value, AES-GCM with Kaizen's
  `ENCRYPTION_KEY`, never in `vals`, never in a list or a search. A list
  shows `••••••••` when a value is set; a reveal writes `repo_reveals`
  BEFORE it decrypts. A masked value sent back is refused.
- `repo_files`: a document column holds LINKS (a Drive file, a shared
  folder, any https address). Kaizen stores where a file is, not the file;
  Drive stays the file store, and each record keeps its old Drive folder
  (`folder_url`, `doc_folders`). Uploads go to Drive through Kaizen (§72).

**The rules are the old engine's**, ported and tested in
`src/lib/repo.ts`: IDs, required / dropdown / number / date / e-mail /
reference / unique validation, and the type conversion (`coerce`) a type
change applies to existing values, with the count converted and cleared
logged. A save is validated on the fields it WRITES: the imported data
predates the rules (a date column with dropdown options, a password kept
as a select), and an untouched old value must not block an unrelated edit.

**Same shapes, same screen.** The four routes (`/api/repository`,
`-edit`, `-structure`, `-reveal`) answer in the shapes the old API had, so
the grid did not change beyond documents (upload → "add a link" and the
record's Drive folder) and its words. Nothing is cached: every open reads
the database as it is.

**Deleting a column** erases its values from every record (typed name to
confirm) and the audit row keeps what was erased — never a secret.
Deleting a table archives it. Type changes only between the plain types;
secret, reference and document columns keep theirs (turning a secret into
text would print passwords).

**The import** is `npm run import:repository` (`--dry` reads only,
`--replace` starts over): reads the old API slowly with retries and small
batches, copies values as they are (a date's timestamp reduced to its
day), re-encrypts each secret, and refuses to finish unless the counts in
Kaizen match what it read. `functions/_lib/repository.ts` survives only for
it; Settings keeps the old link and key as "import source" and they can be
cleared once the import is confirmed.

## 72. Google Drive is the file store — Kaizen uploads into it

The owner: Drive is the storage — 8 TB, reliable, secure, and already where
every record's folder lives. So files are not kept in Kaizen; they go to
Drive, and the record keeps the link (`repo_files.drive_file_id` + url).

**How Kaizen reaches Drive.** One Google account, connected once from
Settings → Google Drive (OAuth, offline access, full `drive` scope —
`drive.file` cannot write into folders the old Apps Script created). The
admin creates the OAuth client in Google Cloud (Internal app, Drive API
enabled, redirect URI shown in the panel) and pastes its ID and secret;
the secret, the refresh token and the access token are encrypted with
Kaizen's key (migration 029) and never reach a browser. The access token is
kept with its expiry and refreshed a minute early, as Hostaway's is.
"Connected" in Settings is asked of Google live, with the storage used.
Why not a service account: it has no storage of its own in a personal My
Drive, and domain-wide delegation needs a Workspace admin — one "Allow"
by the folder's owner is the smaller ask.

**Where files land** — the shape the old repository built:
section → table → record → one subfolder per document column. Imported
records already have theirs (`folder_url`, `doc_folders`); a new record
gets its folder the first time a file arrives; a new table or section
gets one under its parent (the old root is found as the parent of an
existing section folder). Folders are made once and remembered.

**Uploads** go browser → `/api/repository-upload` (multipart,
`repository.edit`) → Drive's resumable upload (the one-request upload
stops at 5 MB). 50 MB per file, because it passes through the Worker's
memory; bigger files go in the record's Drive folder by hand and their
link is pasted. "+ Google Doc / Sheet" makes one in place. Renaming a
Drive file renames it in Drive; removing it sends it to Drive's trash (30
days), as the old app did — Drive first, so Kaizen never lists a state
Drive refused. A pasted link is only ever unlinked. Every one of these is
in `repo_audit` under the person's name, since Drive shows the connected
account as the owner.

## 73. Guest documents — ID and rental agreement, in the daily file's folders

The daily file kept each P2 guest's ID and signed rental agreement in Drive
(cliente-gas 05 documents.js, 06 hostawaycheckin.js). Kaizen does the same
thing IN THE SAME FOLDERS — found by the same names, so a file dropped in
from either side is seen by both and nothing was moved:

  The Link / Reservations / 2026 / 2026-09 / 2026-09-24 / "Sep 24 & Guest" / ID
                                                                          / Rental Agreement

- **The root** is Settings → Google Drive → Guest documents folder
  (`accounts.guest_docs_root_id`; found by tracing a real reservation folder
  up — the daily file's own "Kaizen — Guest Documents" folder is empty).
- **The name** is the daily file's to the letter: `MMM d & first last`,
  first + last name, else guestName, else "Guest" (`docName` on each
  reservation, kept apart from guestName; tested against a real folder).
- **Who needs them is a setting, not a rule** (migration 031,
  Operations → Setup → Guest documents): the right to ask for an ID
  depends on the BUILDING — the P2 building requires it, another may not
  allow it (Airbnb also forbids asking off-platform unless the listing
  says so and it is required for compliance). Stored by listing ID in
  `accounts.guest_docs_units`, chosen by building with unit exceptions;
  it started as the daily file had it (the six P2 units). The board checks
  and flags only those arrivals (○/✓ ID, ○/✓ agreement); any arrival's
  editor can still file documents, marked optional.
- **The agreement** comes from Hostaway when it can: opening an arrival
  asks GET /reservations/{id}; with `rentalAgreementFileUrl` present and
  the folder empty, the PDF is filed as `<unit>-agreement-1.pdf`. Never
  filed twice. The ID never comes from Hostaway (not exposed, any unit):
  upload only.
- **Uploads** go through `/api/guest-docs-upload`, which finds the folder
  from HOSTAWAY's record of the stay, not the browser's — a file can only
  land where the daily file would have put it.
- **Folder IDs** are remembered in `drive_folders` (an address book —
  folder IDs do not change); the files are listed from Drive each time, in
  one query per level, not one per stay.
- **Permission** `guests.documents` — an ID is the most sensitive thing
  Kaizen holds. Given (migration 030) to the roles that edit Operations.
- **Not moved yet:** the external guest-identification sheet the P2
  building reads (18 guestidsync.js). The daily file still writes it, and
  it sees Kaizen's uploads because the folders are shared.

## 74. Importing a Monday board

What the old repository's Import.js did, in Kaizen: Repository → "⇪ Import
from Monday" (or the "+" of a section) → drop the board's Excel export, or
paste the Drive link of one already in Drive → correct the guessed columns
→ Import. `repository.structure`.

- **Drive reads the file.** An .xlsx is converted into a temporary Google
  Sheet, exported as CSV, and the copy trashed — Kaizen carries no
  spreadsheet parser. A .csv is read directly.
- **What a Monday export looks like** (seen on this account's own): board
  name, a group name (or a long description), the header; each later group
  repeats its name and the header. The old importer took those in as
  records. Now groups become a Group column (when there is more than one)
  and repeated headers are dropped (`src/lib/repo-import.ts`, tested).
- **Types are guessed** as the original did, plus: a column titled like a
  password is proposed as SECRET — encrypted on the way in, its values
  never shown in the preview. Monday boards on this account hold
  plaintext passwords (Services, STR Listing Logins). A type that would
  clear values says how many before the import runs; a dropdown keeps
  every value the board had.
- The first chosen column names each record; IDs start at 1 with the
  chosen prefix. Documents are not pulled out of Monday — the export only
  holds links.

## 75. Roles save on every tick

Found 2026-09-25: a role created in Settings kept NO permissions although
its boxes had been ticked. The grid held ticks in the page until a small
"save" under each column was clicked — with fifteen permissions it sat
below the fold — and any other panel's save reloaded Settings and wiped
unsaved ticks. Now each tick (and a rename, on leaving the field) saves at
once, in order, and says so; a refused save puts the box back and says
why. Verified with a real click in a browser against the database.

## 76. The to-do list — on Home and in Operations

One list for the team (`todos`, migration 032; `src/components/Todos.tsx`
shared by both screens). A to-do is a sentence, with any number of
listings — or none, not every task is about a unit — and a deadline only
if it has one.

- **Home** shows the open ones first (overdue, then by deadline, then the
  undated in the order written — `src/lib/todos.ts`, tested), six at most,
  with a door to the full list. **Operations → To-do** has them all, a
  filter by listing, and what was done in the last 14 days. The board
  flags a unit that has open to-dos (☐ n to-dos, the titles on hover).
- Add in one line; tick to close (and untick to reopen); click one to
  change it in place. Due words carry a shape (▲ overdue, ● today, ○ later).
- Done and removed are stamped with who and when, never erased.
- Permission `todos`, given to every role (admin has everything); an
  admin can take it away per role.
- Listings are Hostaway listing IDs Kaizen knows (units), checked on save.

## 77. Work, connected — to-dos, work orders and claims on one backbone

The owner asked for the to-do list to connect with claims and repair work
("órdenes de servicio"), with updates. Inspections stay where they are
(Operations): they have their own cycle and rules.

**One backbone, not three lists.** The unit of work is the task (`todos`,
extended in migration 033):
- **kind** — a to-do, or a 🔧 WORK ORDER: a repair or service job with a
  vendor, the day it is booked for, an estimate and the actual cost.
- **status** — one vocabulary for all work: ○ To do → ◐ In progress →
  ‖ Waiting → ✓ Done (or ✕ Cancelled). The checkbox is Done / To do.
- **owner** (who it is waiting on), **priority** (normal, ▲ high,
  ▲▲ urgent — urgent sorts to the top), listings, deadline.
- **claim** — the case it resolves. The claim is the CASE (what the guest
  raised, what it cost); its to-dos and work orders are how it gets
  resolved. `claim_id` is text matched to `claims.id::text`; deleting a
  claim unlinks its work, it does not delete it (the repair was done).

**Updates** (`work_updates`, one table for tasks and claims): appended,
never edited. Every status or field change writes its own line on the
server — so "what happened to this" has an answer even when nobody typed
one — and anyone can post an update in words. Work added to, closed on, or
removed from a claim is also written on the CLAIM's timeline, so the case
reads whole in one place.

**Where it shows**
- Home: open work, urgent first. Operations → To-do: everything, filtered
  by kind and listing, closed work of the last 14 days. The board flags a
  unit's open 🔧 work orders and ☐ to-dos.
- Claims → open: the claim's work (add a to-do or work order already tied
  to it and its unit), what the work has cost (actual, plus estimates not
  yet invoiced) beside the claim's repair cost — one click to use it; the
  repair cost itself stays a figure a person sets, because a negotiated
  refund is not a sum of invoices — and the claim's timeline.
- Permissions: work is `todos`; the claim link and the claim's timeline
  need `claims` as well.
- **Claims are in the list too** (for roles with `claims`): open claims
  sit above the work as ⚑ cases — worst severity first, then the oldest —
  with their age, how much open work they have ("▲ no work yet" when none),
  and a ⚑ Claims filter. Opening one shows the same case panel as the
  Claims screen (`ClaimCase` in Todos.tsx): its work, what it cost, and its
  timeline. Home's six lines count cases first, then work.
- **Adding starts with a button** (owner, 2026-09-28: the always-open form
  was too much): + To-do, + 🔧 Work order, + ⚑ Claim. Each opens only what
  it needs — what, listing, deadline — and the rest behind one link
  (owner and priority; vendor and cost for a work order). Escape or Cancel
  closes it.
- **A claim stands on its own.** A late checkout or a noise complaint is a
  claim with no work order behind it; work is linked to a claim only when
  there is work to do ("Part of a claim? — No, standalone" by default).
  Late checkout and Early check-in are claim categories
  (`src/lib/claims.ts`, one list for both screens). "+ ⚑ Claim" logs the
  essentials (what happened, unit, kind, severity); refund and source are
  set on the Claims screen.

## 78. Work as a tree — everything starts as a to-do

The owner (2026-09-28): filters by type, urgency and date; a title AND a
description so a task is not a paragraph; and child tasks — a to-do can
hold several things (work orders, other to-dos) or nothing at all, because
it might just be "send a message to someone". Migration 034.

- **Title + description.** The title is short (120 characters in the form);
  the detail goes in `description`, shown as a muted line under the title
  and in full when the task is opened.
- **Sub-tasks, one level deep** (`parent_id`). Any task can hold sub-tasks
  of any kind; a sub-task holds none, so the list never becomes a maze. A
  parent shows ☑ done/total (cancelled ones not counted). New sub-tasks
  take the parent's listings and claim. Removing a parent removes its
  sub-tasks. A sub-task closed long ago is still listed under its open
  parent.
- **Everything starts as a to-do; the type comes after.** A to-do can be
  turned into a work order (kind) or **registered as a claim** — the claim
  is created on the Claims side from its title, description and first
  listing, the to-do is linked to it, and both timelines say so. Needs the
  `claims` permission, checked on the server.
- **Filters** (Operations → To-do): kind (to-dos, work orders, claims),
  urgency (high or urgent, urgent only — for claims, High/Critical and
  Critical), date (overdue, today, this week — which includes the overdue —
  no deadline) and listing. With no filter, sub-tasks sit under their
  task; with a filter the list is flat and each sub-task says whose it is
  (`matchesFilter`, `childrenBy`, `progress` in src/lib/todos.ts, tested).

## 79. Manual cleans — early departures and mid-stay cleans

The owner (2026-09-28): some cleans are not scheduled by any checkout — a
guest leaves early, or asks for a clean mid-stay. They must be done and
paid; and when the guest left early, the clean their checkout would
schedule later must be "not needed", or the unit is cleaned (and paid)
twice. Migration 035.

- **In the record.** A manual clean is a row in `cleanings` keyed
  `MAN-<n>`, `source = 'manual'`, with `kind` (early_departure, mid_stay,
  extra), `for_reservation` and `created_by`. It is paid at the cleaner's
  rate for the unit's size (rateFor), and the calendar, Costs and the
  per-unit rate count it like any clean. The record's passes only touch
  reservation keys (digits), so they never move or void a manual row.
- **Early departure.** The stay is required and checked with Hostaway (it
  must be in that unit; the day must be before its checkout). Its checkout
  clean becomes "no clean needed" as a person's decision
  (`turnover_overrides`); if that checkout is already in the record — its
  day passed, so no pass will rewrite it — the row is corrected directly.
  A line is added to the checkout note (kept with what was there); in live
  mode the record and the Host Note follow at once.
- **Undo.** Cancelling voids the manual row (`cancelled by …`), puts the
  checkout clean back to the rule (a past one back to "unassigned", to be
  reassigned by a person), and takes the line out of the checkout note.
- **Where.** Operations → "+ Manual clean", or from a departure's own row:
  "Guest left early…" / "+ Mid-stay clean". The stays for that unit and day
  are asked of Hostaway. Manual cleans show on their day in the board as
  CLEAN rows. Permission: operations.edit.

## 80. Phones — the onsite team's screen

Checked at 390px (an iPhone) against live data, 2026-09-28. Before: the
page scrolled sideways (the tab bar did not fit), and the board — what the
onsite team works from — showed only Unit and Guest; time, cleaner, next
stay, flags and notes were off screen in a table to drag.

- **Nothing scrolls sideways.** The tab bar and Operations' sub-tabs scroll
  inside themselves; the open tab is brought into view (sideways only, so
  the page never jumps).
- **The board is cards on a phone** (CSS only, same markup): kind, unit and
  time; the guest; next stay; cleaner and pay; flags; notes — labelled,
  since there are no column headers. Tapping a card opens its editor below
  it, fields stacked. Manual cleans (§79) and to-dos read the same way.
- **The Repository is a list on a phone** (`usePhone`): the team looks
  things up — a lockbox, a wifi password — so a tap opens the record full
  screen instead of editing a cell; editing is inside the record.
- Tap targets: checkboxes 20px, chips and tabs 36px high.
- Home and the To-do list already read as one column.
- **Units and Revenue on a phone** (the owner asked for both): each unit
  is two placed lines, not flowed ones — auto-placement had left the money
  figure alone on a third line and dropped "vs target". Units: name and
  occupancy, then the diagnosis, nights open and money at stake. Revenue:
  name and net, then occupancy and vs target — labelled in the row, since
  the column header is hidden. An opened unit's figures sit two to a line.
- Verify with `node scripts/screenshot.mjs <Tab> <out.png> 390` (mobile
  emulation, 2× pixels) against the local server: the page width must
  equal the viewport, and it lists anything wider.

## 81. Home is a summary — every card folds, three items each

The owner (2026-09-28): with many tasks, the to-do list would push the
day's other topics off Home. Home is a SUMMARY, not a workspace, so no one
card may outgrow it:

- **Every card folds** to its title, its count and what needs attention
  (▲ unassigned cleans, ▲ check-ins not ready, the to-do counts:
  ▲ overdue · ● today · ▲▲ urgent · ⚑ claims). Folded or not is remembered
  per card on that device (localStorage — a convenience, never data).
- **Three items, the rest in place.** Each list shows three and
  "Show N more" opens the rest right there; the order puts what needs
  acting on first, so the three shown are the three that matter —
  unassigned cleans, check-ins whose unit is not ready, serious events.
- **The to-do card mixes work and claims by urgency**: overdue or urgent
  work, then High/Critical claims, then what is due today, then the rest.
  One "+ Add" opens the three kinds; sub-tasks show as progress (☑ 1/3)
  instead of being listed. Operations → To-do keeps the full list.

## 82. Removing says what it removes — and can be undone

Found 2026-09-28: the owner meant to remove a SUB-TASK ("Turn down
utilites") and the whole task went ("Shan Eviction", with it). In an opened
task the only Remove sat at the bottom, under the list of sub-tasks — it
read as removing the sub-task, and removed the parent and everything in
it. The confirmation did not say which.

- **Each sub-task has its own ✕ on its line**, with a confirmation that
  names it ("Remove the sub-task “…”?"). The parent's action sits apart,
  says whose it is ("Remove this to-do…"), and its confirmation names the
  task and how many sub-tasks go with it.
- **Undo.** Every removal leaves "Removed “…” (and its N sub-tasks). Undo".
  A removal stamps the task and the sub-tasks it takes with ONE instant;
  `restore` brings back exactly those — a sub-task removed earlier on its
  own stays removed. Both are written on the task's (and claim's) timeline.
- Data: task 7 restored, its sub-task 8 removed, as meant.

## 83. Timelines show the last three

A task's or a claim's updates show the three most recent, newest at the
bottom beside the box to add one; "Show N earlier" opens the rest in place
(the owner, 2026-09-28). What happened lately is what is read.

## 84. Work and claims tied to a stay

The owner (2026-09-28): tie work to a reservation the way an early
cleaning is tied (§79). Migration 036 adds `reservation_id` and
`reservation_label` ("Michal Thomas · Sep 26 → Sep 29", `stayLabel`) to
`todos` and `claims`.

- **One stay picker** for manual cleans, to-dos, work orders and claims:
  the unit (a task's first listing), a day, and the stays Hostaway has
  in it that day (`/api/stays`, open to operations.edit, todos and claims).
  Optional everywhere; the label is kept so lists name the guest without
  asking Hostaway again.
- **From the board**: every stay's editor has "+ To-do for this stay" and
  "+ Claim for this stay", tied to its reservation, unit and guest.
- It follows the work: a sub-task takes its parent's stay, work added
  inside a claim takes the claim's, and registering a to-do as a claim
  carries it over. A claim saved from a form that does not send the stay
  keeps it (the server changes it only when it is sent).
- Rows show it as 🛏 guest · dates, on to-dos, work orders and claims.

## 85. The to-do list in lanes — to-dos, repairs, claims

The owner (2026-09-28): the list mixed to-dos, claims and linked work in
one column and read as clutter. Now every item sits in exactly ONE lane,
by what it is — **To-dos**, then **🔧 Repairs** (work orders), then
**⚑ Claims** — and links show as chips (⚑ its claim, 🛏 its stay).

- Each lane has its count, what needs attention (▲ overdue, ● today;
  ▲ claims with no work yet, or how many are high/critical) and its own
  "+ Add" — you add where you are looking; the separate add row is gone.
- Home: three per lane, "Show N more" in place; an empty lane is one line
  with its "+". Operations → To-do: the same lanes, in full. A kind
  filter, or a claim's own list, is a single list.
- Claims are named by what happened ("P2-4308 · Missing Fob"), their
  category a chip — "CL2260 · Claim" said nothing.
- A sub-task shows only what differs from its parent (unit, claim, stay).
- "Work orders" read as **Repairs** where people choose them.

## 86. Full CRUD on every item in the work list

The owner (2026-09-28): every item must be creatable, editable and
removable from where it is seen. To-dos and repairs already were; a claim
in the list could only be created and opened.

- **A claim is edited in place**: "✎ Edit claim" in its panel — what
  happened, unit, stay, raised on, kind, severity, status, source, refund,
  repair cost — on the Claims screen and in the work list alike.
- **A claim is removed, never erased** (migration 037: `deleted_at`,
  `deleted_by`). "Remove this claim…" names it and says its work stays; the
  list offers Undo. Every reader skips removed claims — the claims list,
  Home, linking work, and Revenue's claim costs. Its work keeps the link,
  so a restore brings the case back whole; both steps are on its timeline.
  The Claims screen's own delete no longer uses a browser confirm and is
  undoable too.
- Verify layouts with `scripts/screenshot.mjs`; chained clicks
  ("css:.a >> Edit claim") open nested panels.

## 87. The done log — closed work, for audit

The owner (2026-09-28): track the tasks done, for audit. Operations →
To-do → "✓ Done log" (the switch beside "Open work").

- Everything closed in a range (default: the last 30 days), newest first:
  when (New York time), how it ended (✓ Done, ✕ Cancelled — and 🗑 Removed
  with "include removed"), who closed or removed it, its listings, stay and
  claim, how many days it took from written to closed, and a repair's
  actual cost. A summary line counts them, gives the median days to done
  and the repairs' total.
- Filters: kind, who closed it, listing. A row opens its whole timeline,
  READ-ONLY — the log is read, not written into.
- "Export CSV": the filtered rows, one per task, for whoever audits it
  (`auditCsv`, tested).
- **Times are New York time everywhere** — the log, the CSV, the range's
  days (`AT TIME ZONE 'America/New_York'`) and every timeline. They were
  UTC: a 7:35 PM close read as 23:35, and fell on the next day.

## 88. A claim's case link on the platform

The owner (2026-09-28): the link to the claim on Airbnb / Booking.com /
Vrbo — the page where it is actually argued — was being pasted into
updates, one line among many. Migration 038 adds `claims.case_url`
(https only).

- Shown as "↗ Airbnb case" (the platform named from the link, `caseHost`,
  tested) on the claim's row, in its panel, and on the Claims screen; set
  when logging a claim, in ✎ Edit claim, or in the Claims form. Like the
  stay, it changes only when sent — a form that does not show it keeps it.
- Backfilled once: a claim whose timeline already held an Airbnb /
  Booking / Vrbo / Expedia link got it (Missing Fob → its Airbnb case).

## 89. Every guest: ID and agreement, asked in Hostaway, shown in Kaizen

The owner (2026-09-28): every guest must sign the rental agreement and give
an ID — asked for ALL listings through Hostaway's guest portal (the owner
sets up the portal); Kaizen shows where each arrival stands. A copy in
Drive stays a per-unit choice (§73) — for now only the P2 building.

- **From Hostaway, for every arrival** (the reservation list carries both,
  no per-stay calls): `reservationAgreement` → ✓ signed / ▲ not signed, and
  `isGuestIdentityVerified` / `isGuestVerifiedByGovernmentId` → ✓ ID
  verified / ○ ID. On the board's arrivals, and on Home.
- **Home: today and tomorrow.** "Check-ins": each arrival with ✓ Signed /
  ▲ Not signed and ✓ ID / ○ ID (verified in Hostaway, or a copy in Drive),
  not-signed first; the folded card says "▲ N not signed". "Check-outs":
  today and tomorrow, unassigned cleans first.
- **Operations → Setup → "Guest documents — copy in Drive"**: which units
  also keep a copy in Drive (P2). Those arrivals also show ○/✓ ID in Drive.
- **House rules** (`scripts/house-rules-id-notice.mjs`, `--dry` first):
  the notice "Identity verification: This property is subject to local
  regulations that require us to verify the identity of every guest…" was
  appended to the house rules of 19 active listings on 2026-09-28, keeping
  every word already there and read back to confirm. 7 listings are
  archived in Hostaway (it refuses edits, 403); 3 are not active in Kaizen.
  Every change is in `listing_text_changes` (migration 039) with the text
  as it was — any listing can be put back exactly.

## 90. The ID where the building can see it; a link to the reservation

The owner (2026-09-28), on P2-4212: the guest's ID IS in Hostaway (the
portal took it) while Kaizen showed "○ ID" — what is missing is the copy in
Drive the building reads.

- **"○ ID" is gone.** Hostaway's `isGuestIdentityVerified` /
  `isGuestVerifiedByGovernmentId` stay 0 when a guest uploads an ID in the
  portal, so "not verified" read as "no ID". Only a positive "✓ ID
  verified" is shown. The public API has no endpoint for the uploaded image
  (reservation detail has no file field; `/reservations/{id}/documents`
  and similar are 404, checked 2026-09-28), so the Drive copy cannot be
  automatic: download it from Hostaway, upload it in Kaizen.
- **Signed ⇒ ID?** Only if the portal makes the ID step required before
  the agreement — a portal setting, not something the API reports.
- **Home → Check-ins**, for units that keep a copy (§73): "✓ ID in Drive",
  or "⇪ ID to Drive" — pick the file, it lands in the reservation's `ID`
  folder (the same upload as the board's guest documents).
- **"↗ Hostaway"** on each arrival (Home) and each guest (board):
  `hostawayReservationUrl` in `src/lib/operations.ts`, one place to fix if
  Hostaway moves it.
- **New listings reach `units` on their own.** P2-4212 and P2-4315 were on
  the board but not in `units` (no sync since they were listed), so they
  could not be ticked in Setup. `/api/operations` now starts a units sync
  after responding whenever a board row's listing is unknown. Both were
  synced and ticked for a Drive copy, like the rest of P2.

## 91. Home, designed for a glance

The owner (2026-09-28): the UX works, the design can do better — "as a
designer with a neuroscience background". What changed, and why:

- **Colour means one thing.** An outline or a colour only on what needs a
  person: red = a failure (unassigned clean, High/Critical claim, unit in
  red), amber = attention (not signed, due today, Medium claim, same-day
  turnover), green = confirmed, blue = something to click. The eye finds an
  odd one out pre-attentively only when there are few; a red flag on every
  Medium claim taught it to ignore red.
- **Labels step back.** On a work row the unit, stay, claim, progress and
  status are soft fills with no outline (only Waiting / High / Critical keep
  one); every outline read as one more object competing with the title.
- **Titles outrank labels:** row titles 14px under 16px card headings (they
  were 16 under 15).
- **The day first.** Check-outs and Check-ins (they have a clock) above the
  to-do card (the backlog).
- **The header is the day's pulse**: each figure a button to its screen, a
  colour and ▲ only when someone must act ("▲ 1 unassigned", "▲ 2 not
  signed"), "✓ all assigned" / "✓ all signed" when not, zeros greyed.
  Singular/plural fixed ("1 clean").
- **No noise.** "Coming up" with nothing in it is one line under the cards;
  an empty group inside it is one clause, not a heading; open claims are
  not repeated there when the to-do card already lists them; "0d open"
  reads "new today"; "+ Add" and "Show more" were at 45% opacity
  (`button.link.tiny` outranked them) — actions are solid now.
- **Phone:** an arrival's flags go under the guest instead of squeezing it.

## 92. SOPs: the procedure next to the work

The owner (2026-09-30): SOP sections, a button for each section's SOPs or
articles, and the option to write new ones and attach them to features.

- **Two axes.** A *section* is a process area of the business, in value-
  chain order (Guest lifecycle → Buildings & compliance → Turnovers →
  Inspections → Maintenance → Claims → Pricing → Costs → Systems → Team);
  the library is browsed by it and editors can add, rename or remove (when
  empty) sections. The *features* are this app's screens
  (`src/lib/sops.ts` FEATURES, Operations per view): an SOP ticks the
  screens it belongs on, and each screen's **📘 SOPs** button in the top
  bar lists them in a side panel — read, write one for that screen, or go
  to the library.
- **Anatomy.** An SOP: purpose, when to use it (trigger), owner, numbered
  steps each with who, "done when", details. An article is free text. The
  text understands `## heading`, `- bullet`, `1. numbered`, `**bold**` and
  https links, parsed to data and drawn as elements — never HTML.
- **Governance.** Draft → published → archived; readers see published
  only. Every change to what an SOP *says* is a new version with a note
  (`sop_versions`); re-filing (section, screens, status) is not. A
  published SOP has a review cadence (default 6 months): editing or
  publishing restarts it, "✓ Mark reviewed" restarts it without an edit,
  overdue ones are flagged and sorted first. A published SOP needs a step.
- **The library measures itself:** published, drafts, review overdue, and
  screens covered by at least one published SOP — with the uncovered
  screens listed as one-click "+ write one" chips (the backlog).
- **Permissions:** `sops` reads (every role, migration 040), `sops.edit`
  writes (roles that hold `operations.setup`; admin).
- **Starter drafts** (`scripts/seed-sops.mjs`, idempotent): check-in
  readiness (agreement + ID, P2 Drive copy), early departure / mid-stay
  clean, log and follow a claim, repairs, a new listing, and the article
  "How we write and keep SOPs" — written from how the screens work, left
  as drafts for the owner to correct and publish.

## 93. Work ↔ Hostaway tasks (and the road to Slack)

The owner (2026-09-30): connect the to-dos to Hostaway's tasks, and
eventually to Slack.

**What Hostaway had** (read 2026-09-30): 668 tasks, every one an automatic
"Cleaning – Guest (dates)" from an automation (`autoTaskId` 375343), all
pending or cancelled, none assigned — unused. 5 Hostaway users. The API
takes tasks with or without a listing, partial PUTs, statuses pending /
confirmed / inProgress / completed / cancelled, and reads times as UTC
"YYYY-MM-DD HH:mm:ss". There is no "updated at" on a task.

**The mirror** (Operations → Setup → Hostaway tasks; off until turned on,
migration 041):
- *Kaizen → Hostaway*, after every change (waitUntil): each to-do and
  repair — not sub-tasks — is a Hostaway task on its first listing and its
  stay; deadline = 23:59 New York; repairs titled "🔧 …"; the owner is the
  Hostaway user whose email / full name / unique first name matches, else
  named in a footer ("— Kaizen OS · Repair #12 · Vendor … · Estimate …")
  that Kaizen strips when reading back. Actual cost → cost. Removed in
  Kaizen = cancelled there, never deleted. Closed or removed work is never
  created there. A failed push is kept on the row (⚠ Hostaway) and retried
  on the next pull.
- *Hostaway → Kaizen*, when a work list opens (at most every 2 minutes;
  `hostawaySync`): each linked task is compared with `hostaway_state`, the
  last state both sides agreed on; only fields that moved THERE are applied
  (status, title, description, owner, deadline, cost), each as a timeline
  line "In Hostaway: status completed · cost $42.00 — “resolution note”".
  A task deleted there is unlinked, not deleted here. Tasks written by hand
  in Hostaway, still open, come in as to-dos (source 'hostaway'); automatic
  ones and Kaizen's own (they carry the footer) never do.
- Owners: Hostaway's users are offered as names in the owner field.
- "Send the N open items to Hostaway" in Setup backfills what was open
  before the switch.
- Verified 2026-09-30 end to end on the real account: created, renamed,
  completed in Hostaway with a cost and note → done in Kaizen with both;
  a second pull changed nothing; test task and to-do removed after.

**Slack — the plan.** Every event in the work already lands in
`work_updates` (created, status, owner, "In Hostaway: …", claims). Slack is
a reader of that stream:
1. *Notifications* — a Slack incoming webhook per channel (Settings), and
   which events go where: work assigned, overdue, done in Hostaway, claim
   opened, arrivals still unsigned at a set hour. Outbound only: no
   Cloudflare Access change.
2. *Two-way* — a Slack app: buttons on those messages (Done, Take it) and
   `/kaizen todo …`. Needs one public endpoint outside Cloudflare Access
   that verifies Slack's request signature, like /api/observations.

## 94. The task manager on Hostaway's model

The owner (2026-09-30), after §93: rethink the task manager to match
Hostaway rather than translate to it. Cleans stay out — they are the
board's, not the team's to-do list.

Kaizen's task is now Hostaway's task, field for field (migration 042):
- **Status** — Hostaway's five: Pending, Confirmed (the owner accepted it),
  In progress, Completed, Cancelled. "Waiting" is gone (never used).
  Existing tasks: To do → Pending, Done → Completed.
- **Priority** — none, low, medium, high, urgent = Hostaway null, 1, 2, 3, 4.
  Hostaway takes any number and documents no scale (probed 2026-09-30);
  PRIORITY_NUMBER in src/lib/hostaway-tasks.ts is the one place to flip it
  if Hostaway's screen reads the numbers the other way round.
- **Owner and supervisor** — Hostaway users, picked from a list kept in
  `hostaway_users` (re-read at most twice a day, and on every pull); the
  name as it was is kept on the task.
- **One listing per task** — as in Hostaway. Several listings chosen when
  adding = one task each; editing keeps one.
- **Start from / Finish by** — a day and an optional time each
  (scheduled_on + start_time, due_on + due_time), New York; sent to
  Hostaway as UTC, 09:00 / 23:59 when no time is given.
- **Cost** and the **resolution note** (asked for once it is completed).

Kaizen's own, not in Hostaway: the kind (to-do / repair, shown there as
"🔧 …"), the vendor and the estimate (named in the description footer),
sub-tasks, and the claim. The mirror (§93) now copies both ways; the pull
brings back every field above that moved in Hostaway.

Verified 2026-09-30 on the real account: owner, supervisor, priority,
start and finish times pushed exactly; Confirmed, then Completed with
urgent priority, a new finish-by, a cost and a resolution note in Hostaway
came back as the same in Kaizen, each on the timeline; a second pull
changed nothing; the test task and to-do were removed after.

## 95. A repair's money

The owner (2026-09-30): a repair's cost belongs in Kaizen's cost records
whether or not the repair is part of a claim.

- **Costs.** Every repair (work order) completed with a cost is a
  one-time expense in Costs, category **Repairs**, on its listing
  (portfolio-wide without one), dated the New York day it was completed —
  `source 'repair'`, `external_ref` = the task id (the existing unique
  index keeps it single). `settleRepair` (functions/_lib/repair-costs.ts)
  runs after every change, from Kaizen or pulled from Hostaway: cost
  changed → updated; reopened, cancelled or removed → deleted; each step
  said on the repair's timeline. Costs shows these rows as "🔧 … · from
  repair" and refuses to delete them there (409): the repair owns them.
  Revenue nets expenses only, so a repair counts once; a claim's own
  repair-cost field stays the claim's case figure.
- **Charge to owner** (a checkbox on a repair, off by default, needs a
  listing): when the repair is completed with a cost, Kaizen also writes
  it as an expense on the listing in Hostaway (`POST /expenses`, amount
  negative as Hostaway keeps them, concept "🔧 Title — vendor",
  `generatedFromTaskId` = its Hostaway task), kept in `hostaway_expense_id`,
  updated (PUT) and removed (DELETE) with the repair. Hostaway puts no
  expense on an owner statement by itself (checked); the statement picks
  it up as any other expense on the listing.
- Hostaway's task `expense` object also generates a linked expense, but
  cannot be updated or removed from Kaizen afterwards; the direct
  `/expenses` route can, so it is the one used. (All probed 2026-09-30,
  every test task and expense removed after.)
- Verified end to end through /api/todos: completed $85 → Costs; $90 →
  updated; charged → Hostaway expense −90 on P2-4212; uncharged → removed;
  reopened → gone from Costs.

## 96. SOPs step by step; the screen's button at the bottom

The owner (2026-09-30): there were two SOP buttons side by side (the
library tab and the screen's own), and SOPs should be step by step and
expandable.

- **The screen's button floats bottom right** — "📘 SOPs for this
  screen · n" (on phones just 📘 and the count), over the page wherever it
  is scrolled; the top bar keeps only the SOPs library tab. `main` has
  room at the bottom so it never covers the last row.
- **A step has a detail** (`SopStep.detail`, the body's markdown habits):
  what opens under the step — where to click, what to check, what to do
  if it goes wrong. Part of the content: changing it is a new version.
  In the editor, "+ how" opens it under the step.
- **Reading**: the steps are an accordion — a step with detail opens on a
  tap, "Expand all" opens them all; the number ticks a step off.
- **Step by step**: one step at a time (Step 2 of 6, a progress bar, who,
  the detail), "✓ Done — next" and "← Back", and at the end the "Done
  when" check. Ticks are the reader's own for that run — nothing saved.
- The check-in readiness draft got details on five of its steps (v2),
  as the first example.

## 97. SOP subsections

The owner (2026-10-01): subsections in the SOP library.

- A section can hold **subsections** — one level only (a subsection cannot
  hold its own), so the library stays a list you can scan
  (`sop_sections.parent_key`, migration 044).
- A section's count includes its subsections, and opening it shows every
  SOP in it and in them (each row names its subsection); its subsections
  are chips at the top. A subsection names itself "Section › Subsection"
  wherever an SOP's place is shown, and links back up.
- Editors: "+ Subsection" on a section; the editor's section picker lists
  subsections under their section. A section is removed only when it has
  no SOPs and no subsections (the API refuses otherwise).

## 98. The SOP panel beside the work

The owner (2026-10-01): an open SOP blocked the screen — it should let you
work. (Later, maybe: Step by step taking you to the screen a step is
about. Not now.)

- **No backdrop.** The panel is docked on the right on a wide screen and
  the page makes room for it (`body.sop-docked` padding), so the steps and
  the work sit side by side; at 980px and below it is a sheet over the
  lower 58% with the page scrollable above. A click on the page never
  closes it — only ✕, or Esc from inside it.
- **It belongs to the app, not the screen** (`App` holds which screen's
  SOPs are open): moving between tabs keeps it open, with its place —
  "Open Home → Check-ins" can be done with the steps still there.
- **Minimize** (▾ or the title): a bar bottom right; the content stays
  mounted, so Step by step keeps its step.
- The floating "SOPs for this screen" button hides while a panel is open.
- `scripts/screenshot.mjs`: `VIEWPORT=1` captures the visible window —
  the only way to see fixed panels and buttons where a person sees them.

## 99. Slack

The owner (2026-10-01): Slack — open tasks, the reservations reminder
(cleans, check-ins, what is missing), claims, CRUD from Slack; a channel
per cleaner, prepared but not wired (cleans change often and are moved
by hand). And: can Hostaway AI escalations be captured?

**Set up** — Settings → Slack (`/api/slack-settings`, `settings` only):
1. the Slack app from a manifest generated for this deployment's address
   (`/kaizen` and interactivity → `/api/slack`; bot scopes chat:write,
   chat:write.public, commands, channels:read, groups:read,
   channels:manage, groups:write, users:read, users:read.email);
2. bot token + signing secret, encrypted (migration 045), test;
3. a channel per topic — tasks, reservations, claims, escalations;
4. which events, and the reminder hours (New York; default 8 AM / 3 PM);
5. Cloudflare Access: `/api/slack` and `/api/slack-cron` need a Bypass ·
   Everyone application (like `/api/observations`); both are in the
   middleware's SELF_AUTHENTICATING list and authenticate themselves.

**Out** (functions/_lib/slack.ts, after the response, never failing the
action): task created / assigned / completed / cancelled / reopened /
changed in Hostaway (top-level work only), claim opened / status changed —
each message with its buttons. **The reservations reminder**
(slack-digest.ts + src/lib/slack.ts digestMessage): morning = today and
tomorrow, every arrival with what is missing (agreement not signed, ID not
in Drive for the units that keep one, clean not assigned), unassigned
checkouts, same-day count, overdue and due-today work, open claims;
afternoon = what is still missing for tomorrow. Built from the board's own
rows. On a clock: `.github/workflows/slack-cron.yml` calls
`/api/slack-cron` hourly with the ingest token (repo secrets KAIZEN_URL,
KAIZEN_INGEST_TOKEN); each reminder goes once a day at or after its hour
(`slack_sent`, claimed before sending). "Send the reminder now" in Settings.

**In** (`/api/slack`): every request must carry Slack's signature for the
app's signing secret, ≤5 minutes old, or nothing is read (tested). The
Slack user is the Kaizen member with the same email — on the allow-list,
with that member's permissions — and the action runs through the app's own
handlers (`/api/todos`, `/api/claims`) as that member, so timeline, Hostaway
sync and repair costs behave exactly as in the app. `/kaizen tasks |
task … | repair … | claims | claim … | today`; message buttons (complete,
start, reopen, edit) and list menus (complete, start, edit, remove with
Undo; claim status, edit, remove with Undo); create/edit forms are Slack
modals. `today` answers at once and sends the reminder when the board is
read (Slack waits 3 seconds).

**Cleaners' channels (prepared)**: per roster cleaner, create a private
`#cleaning-name` and invite them by their Slack email; preview their next
seven days of assigned cleans; "Send now" by hand only. Nothing is sent to
them on a clock.

**Hostaway AI escalations — not capturable by API (checked 2026-10-01).**
Conversations and messages carry no escalation flag; there is no
escalations endpoint; the unified webhooks offer reservation.created/
updated, message.received, task.created/updated only. Hostaway's AI flags
the conversation in its Inbox and can notify by mobile, desktop or EMAIL
(rule-level "Send a notification"). So the way in is the email: point that
notification at a mailbox Kaizen can read, and Kaizen turns each one into
an alert in the escalations channel (and a task). Needs one sample email
to build the parser; none was found in the owner's Gmail.

## 100. A more interactive Slack

The owner (2026-10-01), as UX and project management: manage things in
Slack in pop-ups. Built 1–4 of the proposal (Home tab and threads ↔
timeline later). All English.

1. **The task card** — `📋 Open` on every task message, and first in every
   list menu: one pop-up with the facts (status, owner, priority, listing,
   start / finish by, supervisor, stay, vendor, cost), the description,
   sub-tasks with progress, the latest three updates, buttons (Complete /
   Reopen, Start, 🙋 Take it, Edit) and an "Add an update" box (the modal's
   submit). Every action refreshes the card in place with a one-line note;
   Edit opens the form on top and returns to the refreshed card.
2. **Shortcuts** — ⚡ New task / Report a repair / New claim from anywhere;
   ⋯ "Create task from message" on any message: the form comes prefilled
   (first line as title, the text and its permalink as details) and the
   thread is told "📋 Tracked in Kaizen…".
3. **The reminder resolves, not only reports** — each missing thing is its
   own line with the fix beside it: an unassigned clean → "Assign cleaner"
   (a pop-up with the active roster, or "No clean needed", saved through
   /api/turnover as the member — `operations.edit`); an unsigned agreement or
   a missing ID → "↗ Hostaway" on the reservation.
4. **The owner hears it directly** — a task given to someone (created with
   an owner, or assigned) comes to their Slack DMs with its buttons; each
   morning, owners get their overdue tasks (`slack_sent` key
   `overdue:<day>`). Hostaway and Slack emails differ (only one matched), so
   Settings → Slack → **People** links each Hostaway user to a Slack account
   (suggested by email, else full name); the same link makes "Take it" work.
   **Direct messages: Test** (default — every DM goes to whoever turned it
   on, headed "🧪 Test — would go to …"), On, Off.

The manifest gained the shortcuts, the Messages tab and `im:write`: an app
created from the older manifest is updated in Slack → App Manifest → paste →
Save → Reinstall (the token stays).

## 101. Cleans from Slack, and help that is an SOP

The owner (2026-10-01): the reminder says "4 cleans" but they cannot be
seen or managed; an SOP for using Kaizen in Slack, with help in Slack that
shows it or leads to it; is there something better than /kaizen?

- **🧹 Cleans** beside each day of the reminder, and `/kaizen cleans`
  (`… tomorrow`, or a date): a pop-up with every checkout that day — time,
  unit, beds, cleaner or "not assigned" / "no clean needed", same-day,
  deep, set by hand — each with **Assign / Change** (if the member has
  `operations.edit`). Change opens on top: a cleaner, "No clean needed", or
  "Let the rule decide" (the turnover API's null); saving returns to the
  list, refreshed, with a note. The board takes ~3.5 s and Slack waits 3:
  the pop-up opens at once ("Reading the board…") and is filled with
  views.update when the board is read (`cleansFor`, slack-digest.ts).
- **The SOP "Kaizen in Slack"** (seed-sops.mjs, published, section Systems
  & access, on Home / board / to-do / claims / Settings): eight steps with
  detail — the reminder, fixing what is missing, the cleans, tasks, the
  card, adding work and shortcuts, claims, direct messages. Its id is
  `slack_config.helpSopId`.
- **Help**: `/kaizen help` shows that SOP in Slack, step by step, with
  "📘 Open the SOP in Kaizen"; the reminder carries "❓ How to use this".
  Kaizen opens `/?sop=<id>` at that SOP in the library.
- Better than typing /kaizen: buttons on what already arrives (done), and
  next, the bot's **Home tab** — a standing dashboard of the day, the
  cleans and one's own work (needs the Events API).

## 102. The reminder: a line per section, each managed in its pop-up

The owner (2026-10-01): one reminder message, and a pop-up per section to
manage that section. (And the SOP updated.)

- **The message** — a head line (☀ Today … · ▲ N things need you / ✓
  Nothing missing) and one line per section, each with **Manage**
  (primary when something there needs a person): 🛬 Check-ins (how many
  per day; not signed, ID not in Drive), 🧹 Cleans (per day, same-day;
  not assigned), ☐ Tasks (open; overdue, due today), ⚑ Claims (open;
  high or critical). Afternoon: check-ins and cleans for tomorrow only.
  Each button carries the days it covers. Reading and acting are apart:
  one message in the channel, the work in the pop-ups.
- **The pop-ups** — Check-ins: every arrival with agreement, ID copy and
  the clean before it; "Assign clean" (on top, back to the list) or
  "↗ Hostaway". Cleans: Today / Tomorrow, Assign / Change (§101). Tasks:
  every open task with its ⋯ (Open → the card on top; Complete, Start,
  Edit, Remove with Undo), + To-do / + Repair. Claims: a status select, Edit and
  Remove (with Undo) under each — not an overflow menu, which Slack caps at
  five options (the first version had six and Slack refused the pop-up),
  + Claim. Every action refreshes the pop-up in place
  with a one-line note; forms and cards opened from a list go on top of it
  and return to it refreshed. Nothing new is posted to the channel.
- The SOP "Kaizen in Slack" is v2: the eight steps follow the sections.

## 103. Comments in a fold, the activity log in a pop-up

The owner (2026-10-02): in tasks, the activity log was a lot of visual
noise; then — comments should be a fold, and the activity an activity log.

- **💬 Comments** (what people wrote): a fold in the task, claim and done
  log, closed by default and saying how many; open, every comment whole and
  the box to add one ("Comment").
- **Activity log** (what the system recorded — status and field changes,
  "Sent to Hostaway…", "Recorded in Costs…", restores): a button with its
  count that opens a pop-up, newest first. `src/components/Modal.tsx` is the
  app's first generic pop-up (Esc, ✕ or a click outside; a sheet from the
  bottom on phones).
- Slack's task card shows the latest **comments** only, and its box is "Add
  a comment"; the SOP "Kaizen in Slack" is v4 with the same words.

## 104. An open task: content first, the rest folded

The owner (2026-10-02), as neuroscience / UX / project management: an open
task was overwhelming — a dozen controls of equal weight. Title, then
description, then the comments with the box to add one; status, cost and
the rest expandable.

The order is the order of use, and only the content is open:
1. The task's own row (title and its marks — sub-tasks, status, listing,
   claim, comments) is the heading — not repeated inside; renaming is rare,
   so **Title** is the first field in Details. Then the **description**,
   plain until hovered.
2. **💬 Comments**, open, the last five and the box ("Comment") — the
   conversation is what is read and written most; "Activity log · N" (the
   system's lines, a pop-up) sits on the same line.
3. **▸ Details**, folded, with its summary on the line — status, owner,
   priority, listing, finish by, claim, stay, cost, kind — so where the
   task stands is recognised without opening anything; open: the kind,
   listing and finish by, then every field.
4. **▸ Sub-tasks n/m done**, open while some are still to do.
5. The footer: who added it and register as a claim on the left; bottom
   right, the two ways a task ends — "Remove…" (apart, asked) and
   **✓ Mark as done** (↺ Reopen once closed), the main one, last.

Nothing is saved field by field: an **"Unsaved changes · Discard · Save
changes"** bar appears, sticky at the bottom of the task, only when
something differs from what was saved — the one button is never hunted for.
In edit mode the task is a `<div>`, not a `<form>`: the comment box is its
own form and forms cannot nest. Claims open their comments first too.

## 105. A task's actions on its own row; renaming in place

The owner (2026-10-02): the buttons to cancel or mark as done at the right
of every task; the title changed with a pencil beside it, not in Details.

- Every row ends with **Cancel** and **✓ Done** (closed rows: **↺ Reopen**),
  faint until the row is pointed at, always shown on touch screens. Cancel
  closes it as *cancelled* — kept, reopenable; Remove (deleting, asked)
  stays in the open task's footer.
- **✎** beside the title renames it in place: Enter or leaving the field
  saves, Esc puts it back. Title is no longer a field in Details, and the
  open task's footer no longer repeats "Mark as done".

## 106. Guest documents from Home: picked or dropped

The owner (2026-10-03): on Home's reservations, drag the documents and
upload the ID and the agreement.

- Every arrival (today and tomorrow, for `guests.documents`) shows what the
  reservation's Drive folder holds — **✓ ID / ✓ Agreement** (opening the
  folder) — or **⇪ ID / ⇪ Agreement** to pick a file. Amber where the
  building keeps a copy and it is missing (the ID, §73); grey where it is
  optional. Drive is read for all arrivals now, not only those units.
- **Drag a file over an arrival**: the line offers two zones, "Drop as ID"
  and "Drop as Agreement", each naming the unit and guest it files to. Into
  the same folders as the board (Reservations → … → ID / Rental Agreement).
  A photo or a PDF; a file dropped outside a zone does not open in the
  browser in place of the page.

## 107. Comments from Slack threads; the tasks' check-in and check-out

The owner (2026-10-05): bring the thread's comments back — not everything,
only what is marked ("/update"); and a tasks check-in at 8:00 AM and
check-out at 11:55 PM Central, with every task and the day's numbers.

- **"/update" cannot work**: Slack takes any message starting with "/" as a
  command, and a command typed in a thread does not tell the app which
  thread. So the mark is a **mention**: "@Kaizen …" in the thread of a task
  or claim message Kaizen posted becomes a comment on it, as the member who
  wrote it (commentFromMention drops the mention and a leading "update:"),
  and the message gets ✅ (or a quiet note if reactions are not allowed).
  The app subscribes only to `app_mention` — it receives the messages that
  name it, nothing else of the conversation. Every task / claim message
  Kaizen posts is remembered (`slack_threads`, migration 046) so its thread
  is known; messages posted before this cannot be (reading them back would
  need the channel's history).
- **Check-in** (08:00) — everything open: ▲ overdue, ● due today, ◐ in
  progress, ○ the rest, owners and listings, with Manage. **Check-out**
  (23:55) — ✓ closed today (done / cancelled), ＋ opened today, ○ still
  open, and the lists. Top-level work; the day is the team's local day
  (`taskCheck.tz`, Central by default; dayRange handles daylight saving —
  tested on the 25-hour day). The check-in goes from its time until noon,
  the check-out from its time until 3 AM, so a late scheduler still closes
  the right day; `slack_sent` keys taskcheck:<kind>:<day>. The scheduler
  gained a run at 04:55 / 05:55 UTC — 11:55 PM Central in daylight and
  standard time. Settings → Slack: the times, the zone, "Send now".
- The manifest gained the `app_mention` event (same /api/slack URL, which
  answers Slack's url_verification) and the scopes app_mentions:read and
  reactions:write: update the app in Slack (App Manifest → Save → Reinstall).

## §108 — @Kaizen as a way in; the thread holds the conversation

Owners stay optional: days off and shift changes make them no rule, so
they are for specific work. The check-in / lists show an owner only when
there is one (the "no owner" mark is gone).

- **@Kaizen** in any channel (`parseMention`): *new / repair / claim
  <title>*, *tasks*, *today*, *help* (or the mention alone). A mention
  carries no `trigger_id`, so it cannot open a pop-up; Kaizen answers —
  ephemerally, only to the writer — with buttons (`mention_new_<kind>`)
  that open the existing forms with the title filled in. This works the
  same in the Slack phone app. Other text outside a known thread is offered
  as a new to-do. The offer is deleted once a button is used.
- A to-do saved from a mention (or from "Create task from message")
  replies "📋 Tracked in Kaizen…" in that message's thread, and that thread
  is remembered as the task's (`slack_threads`), so @Kaizen there comments
  on it. A threaded reply uses its thread root.
- In a task's / claim's thread: *@Kaizen comments* → the comments so far
  (latest 10, with 📋 Open for tasks); other text → a comment (§107).
- **Comments written in Kaizen go to the thread** (`commentToThread`): the
  latest remembered thread of that task / claim gets "💬 who · in Kaizen".
  A comment that came from the thread is marked `via: 'slack-thread'` and
  is not echoed back.
- Fixed: "+ To-do" and "+ Repair" shared the action_id `task_new`; Slack
  refuses two elements with one action_id in a message (the /kaizen tasks
  list and the Tasks pop-up). "+ Repair" is `task_new_repair`, read as
  task_new; a test checks the uniqueness.
- No manifest change beyond §107's (app_mention, app_mentions:read,
  reactions:write, im:write).

## §109 — Three Slack messages a day, Central

8 AM, 3 PM, 11:55 PM, all in the team's zone (`teamTz` = `taskCheck.tz`,
Central by default; the reminders used New York hours before).
- **8 AM** — the morning reminder carries the tasks' check-in: its ☐ Tasks
  line is followed by the overdue and due-today tasks by name (up to 6;
  Manage has them all). The separate check-in is off by default
  (`DEFAULT_TASK_CHECK.checkin = null`; it still works if set in config).
- **3 PM** — the afternoon reminder (what is missing for tomorrow).
- **11:55 PM** — the tasks' check-out (§107).
- A morning reminder not sent by the afternoon's hour is skipped (stale);
  the afternoon one says what still matters.
- Settings → Slack: the check-in time field and its "Send now" are gone;
  the zone applies to all three. SOP "Kaizen in Slack" v7.

## §110 — @Kaizen new makes the request at once

For whoever wants one line per request: **@Kaizen new <words>** (or
*repair*) creates the to-do right away, as the member who wrote it
(`Kaizen.quickCreate`) — title from the first line (`quickTitle`, cut at a
word under 120), the listing named in the words (`guessUnit`: spaces and
hyphens optional, longest name first — "p2 4308" → P2-4308), the whole
text and the message's permalink as the description. The reply in the
message's thread (`trackedReply`, visible to the channel) has **✎ Add
details** (the edit form, `task_edit`) and **📋 Open** (the card), and the
thread becomes the task's (`slack_threads`). The usual "created" news, the
Hostaway mirror and the owner DM follow as for any new task.
- *@Kaizen new* with no words → the form button (§108). *@Kaizen claim …*
  stays a form (a claim needs a listing, a date, a category).
- The plain-text offer's "+ New to-do / + Repair" now make it at once too.

## §111 — 💬 Comment on a task, from any list

A text line in Slack cannot open a pop-up (a link only opens a web page),
so every message that lists tasks carries a menu, **💬 Comment on a
task…** (`pickTask`, action `task_pick`; late first, then due today, up
to 100): the 8 AM message, the check-in / check-out, /kaizen tasks and the
Tasks pop-up (where the card goes on top). Choosing one opens its card
with the cursor in *Add a comment* (`taskCard(…, focus)` →
`focus_on_load`). One-task messages say **💬 Comment** (was 📋 Open); the ⋯
menus say **💬 Open & comment**. The digest and check facts now carry
task ids.

## §112 — Every pop-up from the help; @Kaizen claims

Claims could only be reached from the 8 AM message's Manage or /kaizen
claims. Now **@Kaizen claims** lists them (the claimList with status,
edit, remove), and both helps (*@Kaizen* / *@Kaizen help* and */kaizen
help*) start with buttons to every section's pop-up (`sectionButtons`):
☐ Tasks · ⚑ Claims · 🛬 Check-ins · 🧹 Cleans — the same sec_* pop-ups as
Manage; without days they cover today and tomorrow.

## §113 — Claims have a card, with their comments

Like a task's card: **💬 Comment** on every claim row (/kaizen claims,
@Kaizen claims, the Claims pop-up — where it goes on top) and on claim
messages opens `claimCard` (callback `claim_card`): the case's facts,
description and platform link, every comment (latest 10), and *Add a
comment* with the cursor ready. "Add comment" saves through /api/claims
`note` and the card stays open with it in. Status and edit stay on the row.

## §114 — #kaizen-ops; @Kaizen all

#kaizen-ops (C0C72JDKZ53, public, the team) receives every topic — tasks,
claims, escalations, reservations. #kaizen-task (private) is the test
channel: previews and trials go there. **@Kaizen all** (also *status*,
*reminder*, *summary*): the morning reminder right now — check-ins and
cleans for today and tomorrow, tasks, claims — plus "Today so far: ✓
closed · ＋ opened · ○ open" (team's day), posted in the thread of the
asking message: everyone sees it, the channel stays one line. *@Kaizen
today* stays the private version.

## §115 — Private answers inside the thread

@Kaizen's private answers (tasks, claims, today, help, the "make it a
to-do?" offer, errors) go in the thread of the asking message, so the
channel loses nothing. Slack shows a private (ephemeral) reply only in a
thread that already exists — tested: on a message with no replies it is
unreachable — so Kaizen first posts one public line in the thread, "🔒
Answered @who privately here", then the private reply there. A mention
already inside a thread answers in that thread with no extra line.
Task facts no longer say "no owner" (§108) in /kaizen tasks either.

## §116 — The Cleans pop-up says what leaves and what arrives

The owner (2026-10-07): in Slack's Cleans → Manage, show the departing reservation and the next
check-in, to get an idea of each job. Every clean gets two lines (`cleanContext`):
↗ Out — guest, nights, guests, channel (Revenue's labels), total; ↘ Next in — "same day" with
its time, or the date and how many days the unit stays empty, then guest, nights, guests and
total. Totals only for members whose role holds `money` (the board's rule, §63/§65). `cleansFor`
reads the board a week past the day so the next guest is on it; past that, only the date shows.

## §117 — Logging a cost from Slack, always through the form

The owner (2026-10-07): register costs that are not repairs from Slack — not automatic, it
must ask for every field. `@Kaizen cost 45 towels P2-4308` answers (privately, in the thread)
with **+ Log a cost**; `/kaizen cost …` opens it directly; the help's **+ Cost** too. The form
(`costModal`) asks what, amount, category, listing (or "Shared — split across live units") and
date, all required; it is prefilled from the words (`amountIn`, `guessCategory`, `guessUnit`)
and nothing is saved until Save. It writes Costs → One-offs through /api/expenses as the member
(`costs` permission). The categories moved to `src/lib/costs.ts` so Costs and Slack share them.
No ⚡ shortcut yet (it would need a manifest update).

## §118 — The repository's Archive, and searching everywhere on purpose

The owner (2026-10-09): an archive option, so retired tables are not visible unless you go into
that section — then archive the old Login tables; and searching all tables by pressing Enter is
not intuitive. Archived tables now come apart in `loadMeta` and are listed under **Archive** at
the foot of the list; one opens read-only (only the list read accepts `archived=1`; every edit
and structure route keeps asking for a live table), out of search, with ↺ Restore
(`tables.restore`). Typing filters the open table; a bar under the box says how many match here
and offers "🔎 Search all tables for …" — highlighted when nothing here matches. Tools and STR
Listings were archived after their records moved to the three Accounts & logins tables (no
record erased). SOP 9 explains search, reveal, updates, where a new account goes, and archiving.

## §119 — No "created" notice for tasks made in Slack

The owner (2026-10-10): a task created in Slack does not need the channel alert — only work from
other sources does. `Kaizen.todo()` marks every create from Slack `via: 'slack'`; /api/todos then
skips the "To-do created" notice (the Hostaway mirror and an owner's DM still happen). @Kaizen new
keeps its "Tracked in Kaizen" reply in the asker's thread. Closing, starting or reopening keeps
the §115-era rule (in place when done from the channel's own message).

## §121 — Cleaning assignment by stars (designed and built 2026-10-11; tiers still deciding)

The owner: the cleaning rule must be easier to adjust — reservations rated by nightly price and
the previous stay; cleaners with a price and a rating; the stars must be met for each stay.
Decisions: the previous stay counts by its **nights**; when several cleaners qualify, the
**cheapest** wins; cleaner stars are **set by hand**; **+1 star for a same-day turnover**, and a
**max cleans per day** per cleaner. The full design is in docs/modules/operations.md (Open
items). Why it replaces the tier rule: it judged by the next booking's TOTAL (ten cheap nights
outranked two expensive ones), had three fixed tiers with one primary each, hid its thresholds,
and the team was overriding it by building (P2 → Veronica, CL → Michelle) — zones now carry that.

Built the same day (migration 047). Choices made while building: **zones** are derived from the
unit name (building prefix "CL"/"P2", everything else "Houses"; a cleaner with none ticked covers
all, which is what every cleaner did before). The **next guest's nightly price** counts only
inside the next-booking horizon and never for an iCal block; otherwise the unit's median nightly
over the loaded stays. A day is decided **most demanding clean first**, so the ★5 turnover gets
the scarce ★5 cleaner before a ★2 clean fills her max; overrides take their slot before the
rule. Equal cost → fewer cleans that day → more stars. The star answer is computed on every
board even under the tiers (`row.stars`), which is the side-by-side week; `accounts.assign_rule`
flips it. Setup refuses to save until the exact proposal has been previewed. First preview on real
data (Oct 11–21, 27 cleans, default bands, stars seeded from tiers): 11 change cleaner, below-stars
12 → 6 (the 6 are hand-set), pay $3,270 → $3,195.

## §122 — The crew page: each cleaner's cleans, invoice, extras and schedule (2026-10-11)

The owner asked for a link per cleaner ("/#Karina") to see their cleans, what was billed, what was
flagged, their weekly or monthly invoice, and their calendar — the calendar only once the schedule
is verified ("no quiero que agenden equipos just because"). Then, while it was being built: extras
on the price approved or denied by the team with a note; a declined clean goes back as TBD;
receipts/invoices/photos as evidence for extras; the last date the team confirmed and the
movements since (extensions…); and **never show cleaners their ratings**.

Decisions. **Sign-in, not a name in the URL**: the app is behind Access, and a name-in-URL page
would let anyone read anyone's pay. The owner chose Access one-time code by email, with the
secret link kept as a fallback "por si la tecnología no los deja". The link route is separate
(/api/crew-link) because it must sit behind an Access *bypass*, where identity headers can be
forged — it reads none. Found while building: `accessOf` treats an address with no member row as
**admin**, so a cleaner reaching the app would have had everything; cleaners are resolved before
that default. "Flagged" = excluded/not paid (with the reason) + flagged by hand (new). Invoice =
built by Kaizen. Calendar: per-day publishing was rejected ("ellos necesitan agendar") → a global
switch, off until the star schedule is checked, then live, plus a **confirm** snapshot the
movements are measured from. Files go to Drive like guest documents. Verified on a Neon branch
in shadow mode (no Hostaway writes): extra → approve → invoice $455 + $25; decline → board TBD,
rule picks K&M not Irene; a simulated extension and cancellation show as movements; a cleaner's
Access address gets 403 on every other route.

Later the same day: the crew week is **Saturday–Friday, paid on Saturday**; monthly is the whole month,
paid in the first days of the next (the owner). Some cleaners are monthly, so it stays per cleaner.

## §123 — Cancellations after arrival, hand-assigned cleans shown at once, corrections (2026-10-11)

**Cancellations.** Every cancelled booking used to void its clean. Hostaway, Jun–Oct: 19 non-iCal
bookings cancelled on or after the arrival day; four had recorded cleans voided (Michelle $35 and $55,
Veronica $90, one TBD). The owner: after check-in usually there is a clean, before not — "lo más
sencillo es marcarla TBD y confirmar"; the day is the same or the next "depende de la hora". Hostaway
gives the cancellation time (taken as UTC) but not whether the guest got in — same-day cancellations
before check-in time and Booking.com no-shows cancelled after arrival both exist — so Kaizen never
decides: cancelled before the arrival day = no clean; on or after = TBD, unpaid, held for a person, the
day proposed by noon New York. A settled row is never undone by the daily reconcile.

**Hand-assigned cleans** show on the cleaner's page at once, calendar off or not — a person checked them.
**Corrections:** a past clean's deep/price can be corrected with a note the cleaner sees (a "deep" that
was not done as one). Older rows from the sheet carry no bedroom count; the unit's is used, and a
correction that would leave a clean unpriced is refused.

## §124 — "Next 10 days" becomes Movements: any dates, and flags from the board (2026-10-11)

The owner: flag from the board, call it **Movements**, let the dates change, default 10 days. Asked
whether the dates may go back: **yes, past and future** — flagging yesterday's bad clean is the use.
The board is computed live from Hostaway from today on and the past is frozen in the record, so a
window is two sources: days before today read the cleanings record (`/api/cleaning-log`, which now
returns `kind`, `flag_note`, `edit_note`, `needs_confirm`), today on is the live board (`days` = to −
today, at least 10, at most the server's 30). The record keeps no arrivals; the page says so. Flags
reuse §122's `crew-admin` flag/unflag on the record key; `/api/operations` returns the window's flags.
In live mode every board load writes each departure in the window to the record (recordCleanings)
before answering, so a flag ahead has its row; a clean that moves keeps its key and so its flag. Corrections of a past clean
stay in Operations → Crew. Not tested by flagging a real clean (cleaners can read flags); the
flag route is §122's, unchanged.

## §125 — Levels replace stars (2026-10-11, built, not switched on)

The owner was not convinced by ★1–5: "all of them are very good — price can decide; Karina & Marvin and
Irene give something more; Veronica is a step below; Michelle is for emergencies and mid-stays, by
hand". So three levels, not five stars, and his rule: a stay of 10+ nights with no mid-stay clean in
its last 5 days needs the high level; otherwise the next guest's value decides, but only for a check-in
less than 4 days away — further out, or nothing booked, the clean stays TBD ("not worth a top cleaner
for a one-night guest a week away") until a booking lands close enough, or a person assigns it the day
before. Nobody free at the level → TBD, not someone below; the "below stars" flag is removed. Mid-stays
count only if registered in Kaizen — "asumimos el riesgo, DEBE ESTAR". Max per day: K&M 3, Irene 3,
Veronica 2 (proposed in Setup, not written). Irene is the default for a 2BR high clean simply because
she is cheapest there.

First read-only preview on production (Oct 11–21, 29 cleans, his capacities): 10 change cleaner, 7 go
TBD waiting, pay $3,220 → $2,330 — but most of that drop is the 7 waiting cleans not being counted, not
savings. Irene's deep card is blank, so her deep cleans price at her ordinary rate ($80 vs K&M's $140)
and the rule picks her for deep high cleans. Not built yet: his "the cleaner who already had it takes
the new reservation's checkout" — asked to confirm with an example.

## §126 — Deep only when confirmed; a rebooking is not a cancellation (2026-10-11)

**Deep.** The owner: a deep clean must be confirmed — off by default, with a grey suggestion; all cleans
are regular. A long stay (deepCleanNights) now only suggests it; the clean is deep, and paid deep, only
when a person sets it on the row.

**Rebooking.** The board asked "who cleaned this cancellation?" for P2-4308 on Oct 10–12, and there had
been no cancellation: Jennifer's booking 67429519 was cancelled at 18:06 UTC and 67446752 created at
18:12 — same Airbnb guest id (278003205), same unit, same dates; an Airbnb change shows in Hostaway as a
cancel plus a new reservation. Now a cancelled booking with a live booking by the same guest overlapping
it in the same unit is a change: no clean to confirm, and a clean already held is released. A different
guest overlapping is not — Cynthia's booking on the same unit, cancelled at 00:18 on the 10th, the day
Jennifer arrived, is still held: the unit may have needed a clean before her.

## §127 — Cleaners see 4 days ahead, the team verifies nothing, 👁 on the board (2026-10-11)

The crew page showed rule-picked future cleans in its Cleans list while the calendar, rightly, did not
— one rule now decides what is ahead everywhere. The owner did not want to send cleaners anything to
book their crews on, nor make his team tick every clean to publish it: "el equipo ve los 10 días pero
no debe verificar, solo ser mindful de hasta 4 días porque eso lo ven los cleaners — márcalas con un
ojito". So: a cleaner sees what a person assigned, and the rule's picks 4 days ahead (under the levels
rule a clean is only assigned once the next guest is within 4 days anyway); the board marks those 👁;
a daily snapshot replaces "confirm the schedule" for "changes since", and compares only what was in
view, so cleans merely entering the window are not reported as new. Checked on production: Karina &
Marvin see Oct 11, 12 and 15; the board's 👁 stops at Oct 15.

## §128 — Correct the pay when flagging; SOPs for the team and the cleaners (2026-10-11)

The owner asked that flagging a clean can also correct its pay, and for SOPs for his team and the cleaners.
A flag on a clean due today or before now takes an optional corrected pay, recorded as a correction (who,
when, the flag note as the reason) that the board's record keeps while the same cleaner holds the clean —
before this, a correction on today's clean would have been overwritten on the next board load. The
"Schedule shared with cleaners" card still said cleaners saw nothing ahead and offered "Confirm the
schedule" — both untrue since §127; it became "What cleaners see ahead", information only. Three SOPs were
written as drafts (agents draft, humans publish): the team's daily part with the cleaners' pages, giving a
cleaner access, and the cleaners' own guide — which, published, appears on their page, since cleaners have
no access to the SOP library. The mid-stay SOP gained why recording mid-stays matters under the levels rule.

## §129 — The cleaners' page in Spanish (2026-10-11)

"Para los cleaners agrega versión en español de todo." The app's rule is English UI; the crew page is the
exception, per cleaner: a default set by the team, switched by the cleaner on the page and remembered.
Every sentence a cleaner reads — dates ("dom 11 oct"), periods, paydays ("el sábado 17 oct", "los
primeros días de noviembre"), movements, invoice lines, the reasons Kaizen writes when a clean is not
paid, the phone-calendar file, and the server's error messages — has both languages; what a person typed
(a flag, a denial, an extra's description) is shown as written. The cleaners' SOP has a Spanish twin, and
the page shows the one in the cleaner's language. Not translatable from here: Cloudflare's sign-in screen.

## §130 — A booking cancelled before arrival: "no clean needed", nobody on it (2026-10-11)

The owner: those cancellations should read "no clean needed" or unassigned, to avoid misunderstandings.
A clean voided for a cancellation kept its cleaner and price, so lists showed a cleaner on a booking that no
longer existed. Now it becomes "no clean needed" with no cleaner and no price; who had it stays in
decided_by ("cancelled before arrival — it was Michelle's"). If the booking comes back, the clean returns
unassigned. Eight rows in production were corrected (migration 054). One of them, P2-4308 on Oct 11, was in
fact cancelled after arrival; the daily reconcile moves it to "confirm who cleaned", keeping whose it was.

## §131 — A booking lands in the gap: the cleaner keeps the clean before the next guest (2026-10-11)

The owner's case: a stay ends, a big booking arrives four days later, so the checkout goes to cleaner A.
Then a cheap booking lands in the gap. The checkout now prepares for the cheap guest, so by its value it
goes to B — "and A takes the new booking's checkout", as if the stay before had been extended. A keeps
the clean that prepares for the big guest. The record now stores which reservation each clean prepares
for; when that guest is no longer the next after the recorded checkout, the cleaner the rule had given it
to is carried to the new booking's checkout, marked ↪ on the board. Only the rule's decisions move — a
person's choice stays — and it starts with cleans recorded from now on.

## §132 — "Vent and Cinema sound" twice: Kaizen's own tasks imported back as duplicates (2026-10-11)

Napa Valley's repair #42 showed twice. The §120 bug had unlinked Kaizen to-dos from their Hostaway tasks;
the fix stopped new unlinking but did not repair the links, and the pull then imported those Hostaway
tasks as new to-dos — 8 duplicates of 7 to-dos (#46–#53). The import was meant to skip Kaizen's tasks by
their footer, but it looked for "\n\n— Kaizen OS"; a task with no description carries the footer alone
(the body is trimmed), so it was not recognised. Now the footer is matched anywhere at the end, a
Kaizen task is never imported, and if the to-do its footer names has lost its link, it gets it back.
Repaired: the 7 originals re-linked to their Hostaway tasks (state taken from Hostaway, so the pull does
not overwrite Kaizen), the 8 duplicates removed (soft), one comment moved to #33, a note on each original.
Nothing was written to Hostaway. Three to-dos disagree (Kaizen completed, Hostaway open) — left for the
owner: #19, #25, #33.
Then, auditing the integration: 22 Kaizen to-dos had lost their Hostaway link to the same bug, and every one
of their Hostaway tasks still existed. Hostaway's full task list still fails (403), and tasks without a
listing are only reachable by id — so a to-do edited while unlinked would have created a second Hostaway
task (how Shan Eviction got two). Now, before creating, Kaizen recovers the lost link from its own note
"Sent to Hostaway as task #N" (checked against the task's footer) or from the listing, and updates that
task. The 20 recoverable links were restored with Hostaway's current state as the snapshot — nothing
written to Hostaway, nothing changed in Kaizen. 16 tasks remain done in Kaizen and open in Hostaway; the
owner chose to leave them as they are.

## §133 — Inspections become a checklist that turns findings into work (2026-10-12)

The owner: inspections should walk the unit room by room (by its number of rooms), with a customizable,
quality-first checklist; a pop-up with fixed Cleaning / Repair / Purchase buttons on top and the rooms
below; at the end, what needs attention becomes work — a purchase is a to-do, a repair a work order not
yet assigned with a sub-task to assign and schedule it; cleaning findings go to the next clean or a new
one, the inspector decides at the end; vendors in a directory (a page later); photos required on a
finding; repairs and purchases go to Hostaway like any task. Built so: a template per area edited in
Setup, sections from bedrooms/bathrooms, every tap saved (a phone losing signal loses nothing), and a
review that blocks finishing without a photo and a decision. Testing found finishing was not atomic — it
made the work and then failed on a missing next clean, so a retry would duplicate it; now everything is
checked first and a finding that already made its work makes nothing again. The phone view of
Inspections was 555 px wide on a 390 px phone (unwrapped tables, calendar names); fixed, and hidden
file inputs are hidden everywhere (it affected the cleaners' "+ receipt" too).
Review pass the same night: a plan imported from the daily file has only the unit's name, so its
checklist would have had one bedroom and one bathroom and no next clean — the unit is now found by
name when it starts; "the inspector is never who cleaned last" was only enforced by the screen, now the
server refuses it too; the ✓/▲ buttons had light colours in the dark theme. SOP drafts: "Inspect a unit
with the checklist"; the cleaners' guides (both languages) say what 🧾 "From the inspection" means.
The owner then described the review he wanted: repairs, then purchases, then cleaning, each with notes,
"confirm and continue" or edit; all purchases as one task; cleaning as one choice — the next clean or a
new one. Rebuilt so: a step wizard, one shopping-list to-do with a sub-task per item, and a group choice
for cleaning findings.

## §134 — Inventory: counted by the team, reported from the field (2026-10-12)

The owner: lay the foundations of inventory — cleaners report what they took for cleans (to foresee
orders), what they bought, and when something the system says exists is not there; the manager registers
and reconciles with counts. And the cleaners' own hires must be able to report, ask, inform and confirm
what they took, with no account, from a link shared by WhatsApp, light on a phone, making the task.
Built so: nothing stores "the stock" — every event is a move (count, used, purchase, adjust, missing) and
the level is the last count plus what came and went since, which is what makes reconciling possible (a
count shows the gap). A "not there" report does not zero the record on one person's word: it flags the
item and makes a "Check stock" to-do; only the team counts or corrects. Use per clean starts as an
estimate and is learned after 3 reported cleans. What to order = the next 14 days' cleans × use + the
minimum − the record, as one shopping to-do with a sub-task per line (the inspection's shape, §133).
The cleaner's page got "Supplies & problems" (right under Coming up) and "People who clean with you": a
per-cleaner link, encrypted so it can be shared again and rotatable, opening `/report` — one card, the
helper's name kept on the phone, English/Spanish, no access to anything of the cleaner's. Testing on the
branch: the first order plan had 273 lines — every never-counted unit was treated as empty and so needed
everything; now only counted items are ordered and never-counted units with cleans coming are listed to
count first. Open: the Access bypass for `/report`, transfers from Storage, purchases into Costs.
The owner's correction the same morning: the share button goes on each clean, not on the team, and the
cleaner's actions belong in one "Options" list per clean — a card per feature was overwhelming; it is
for older people, so practical and mistake-proof. Rebuilt so: the helper link is per clean (058; the
team-wide token of 057 dropped before anyone used it) and fixes the unit and day itself; the report
form is one question per screen with + / − instead of a keyboard, the Send button saying what is
missing, and all lines sent at once or none. Then: several people can work one clean — photos BEFORE
and AFTER to Drive (a folder per unit and clean) and "done" / "reopen" (059), as numbered steps; done
needs an after photo, reopening asks "Yes, reopen". The helper page's header became one line (language
beside day/night) so the clean fills the screen. Testing uploaded two test photos to the real Drive
(the branch shares the Google connection); trashed after.
Then the owner: a daily thread of cleans in #kaizen-ops saying when photos go up or a clean is done; and
what a cleaner needs must be a task with a priority, as problems are. Built so: an event "Cleans: one
thread a day" (off until he ticks it) posts one message per clean date in the Reservations channel, one
line per clean and stage that is edited as photos arrive (five photos are one line, not five messages),
and a reply per done/reopened; the row is taken before posting so two photos at once do not make two
day messages (tested: two concurrent uploads, one message). Problems and needs ask "How urgent?" (three
big choices, required); every field to-do is announced in Slack like work made in the app. Tested on
the branch with all channels pointed at #kaizen-task.
Testing it on his phone, the owner found the photo buttons differed from place to place, and asked that
"what I took" be required and mean what left the STORAGE, not what was already in the house. Now: one
photo picker everywhere (camera — one shot, "take another" — or gallery, several; thumbnails with ✕);
a clean has four steps, the second required (lines, or an explicit "I took nothing from storage"), and
done is refused without it; a `taken` move lowers the storage and leaves the house's record alone, and
the storage's order is forecast from what each house's cleans take (061).
He could not see the reports under the steps: the helper page now opens with the clean as its header
(unit, then the day small; "helping …" dropped as irrelevant) and two big tabs, "My clean" and "Report or
ask"; the reports in his order — wrong, need, missing, bought.
Then: each cleaner in their own Slack channel — tomorrow's cleans at 6 PM, today's at 9 AM, and what
their helpers report or send. Built off by default (Settings → Slack → 6), in the cleaner's language,
only on days with cleans, the board read once per pass; helpers' photos are one growing line per clean.
He asked what happens when a cleaner sends one helper two cleans: each link opens its own clean, but the
phone remembered only the last — now it keeps all of them and offers a switcher. And he reminded that
several people share one link: yes — each report carries its sender's name.
The cleaner's page was then laid out his way: their own cleans on top, each with the helper's tabs (my
clean, report or ask) plus the extra and the helper's link; the rest — coming up, calendar, cleans and
pay, help — as sections below, one at a time; future cleans only share the link or say "can't do it".
The "Options…" list per clean is gone.
He found the top wasted space: the header and greeting became one line and the sections moved right under
it — Today (a button per clean), Past (open to edit, close each), Future (share or turn down) and Pay
(with the same small buttons on recent rows).
Past cleans became a record, not a form: their photos (served through Kaizen, only to that cleaner),
done, what was taken, and an extra still possible — no reporting or photos after the fact. A clean given
to someone else now reads "cancelled" to the cleaner who lost it.

## §135 — Inspections from a link, like a clean's helper (2026-10-12)

The owner asked for inspections the team can "enter easily", using the cleanings' logic: a mock first
(rejected as a separate page — "give me a real one with Kaizen's link"), tried on apartment P2-1304.
The team sends a link per scheduled inspection (🔗 Link → WhatsApp); it opens `/report#i=<token>`, the
same field door as the helpers' (§134), so the existing Access bypass covers it and no new path was
opened. The page is the helpers' look and habits: unit and day on top, name once, EN/ES, a numbered step
per room, one item per screen with big ✓ OK / ▲ Problem / N/A, "everything else here is OK", a problem
needs a photo and what it needs (Repair / Buy / Clean, the item's usual one suggested). Answers go through
the same inspection-run lib as the team's pop-up, saved on each tap. **The inspector sends; the team
finishes** — Review & finish (§133) stays with the team and is the only place work is made, so a link
holder never creates work orders or Hostaway tasks. Sent is locked until reopened from the link.
The link ends the day after the inspection, or when it is finished or cancelled.
Operations: "By cleaner" had lost its point (each cleaner's page does it) and was removed; Setup — one
long page — was split into sections (general, cleaners & pay, crew pages, inspections, inventory), and
each view got a ⚙ that opens its own section. The supplies list moved from Inventory into Setup.
Then the owner: the inspector's link must show the same view as the team's, photos are never required,
and on a phone the scheduled list hid Start / Continue. The link page became the team's sheet
(`InspectionRun`) reading and saving through the link, ending in "Send to the team" (the team still
reviews and finishes); photos became optional in the rule, the server and every button; the scheduled
rows put the unit and the buttons first.

## §136 — The clean carries how to get in, and the Wi-Fi (2026-10-12)

The owner: make sure every unit has its address, cleaning code, access type and — with a smart lock — the
code, and give them to the cleaners with the clean (a code per cleaner later, for security). The data
was split: the Repository's unit tables (the team's) had the lock types, cleaner codes and lockboxes —
complete for the Cortland units and the houses but not for the Links apartments' Wi-Fi, and nothing for
Bobcat — while Hostaway had the address and Wi-Fi of all 21 active listings (and a door code only for
Bobcat, the guests'). So each comes from where it is complete: address and Wi-Fi synced from Hostaway
into `units` (063), the lock, cleaner code and lockbox from the Repository, matched by name or unit
number (the Links apartments are P2-… in Hostaway and LP-… in the Repository). The cleaner sees them on the
clean of the day (folded until tapped), the helper on the clean's link; ahead, only the address; admin
and backup codes never. Three units are left for the team to fill, listed in Setup → Crew pages.
The cleans' thread was switched on, and the owner expected it to come by itself: it now does — the clock
posts each day's message in #kaizen-ops at the morning hour with every clean of the day, and the message
is re-drawn as photos and "done" arrive (064 keeps the list).
He then pointed out that Ops must know everything and the thread did not accumulate: photos were one line
edited in place and the reports, extras and declines never reached it. Now every event on a clean is its
own reply in the day's thread (photos batched per person within 15 minutes), with the summary message on
top still re-drawn.

## §137 — Everything spent reaches Costs; handymen like cleaners (2026-10-12)

The owner asked for repair work like the cleaners' (a link, an account, or handled inside), handymen
recording what they spend, and — "importante" — every repair, clean and purchase in Costs. Costs held
three manual rows: the cleaners' pay ($26.7k since April), approved extras and every purchase were
outside the profit. Now every money flow writes its own expense, keyed so it can be re-run: cleans and
approved extras by a nightly sync that follows the record (back-filled from April), any to-do completed
with a cost (not only work orders), the team's inventory purchases at once, and money paid in the field
only after a person approves it (`field_expenses`, 065) — a field purchase must say what it cost.

Handymen (066): the cleaner's page, for a repair. The team sets the day in the work order and, if the
vendor has no account, taps "📤 Send to vendor" (WhatsApp / SMS / copy) — a `/report#w=` link that lasts
until the day + 7 and dies if the vendor changes or the order closes. A vendor with an email in the
directory signs in instead and sees all their open work orders (role `vendor`, like `cleaner`: checked
in accessOf, skips the allow-list, one route). Or neither: the team runs the repair inside, as before.
The page is five numbered steps, folded, each showing where it stands — accept the day, photos before,
photos after, charges, done — plus a note; EN/ES. The owner's three decisions: the access shows **only on
the day set** (and not once closed); **no preset price** — each charge (labor or materials, receipt
attached) waits for approval, and the approved sum becomes the repair's `cost_actual`, which
`settleRepair` turns into Costs › Repairs; **"can't" turns into a task** — the order goes back to pending
and gets a high-priority "Reschedule — X can't on <day>: why" sub-task, and the link closes. Every step
is an activity line on the work order and a reply in its Slack thread, so the team never asks. Tested on
the Neon branch end to end: link → accept → photo → $120 labor → note → done → deny without a note
refused → approve → cost_actual 120 → expense Repairs #73; "can't" → sub-task #75, link refused; another
vendor's order refused through /api/vendor.

## §138 — Inspection areas and where each item applies (2026-10-12)

The owner: the inspection setup needs areas the team can add, and items that apply to every unit, to houses
or to apartments ("según el repositorio, si falta, pon una columna"), or to some units only — "las cosas de
piscina solo aplican a bobcat y amber". The Repository had no such column (its "Type" is bedrooms; the split
was only implicit in the Houses table), so 067 adds **Property type** (House / Apartment) to the three Units
tables, filled from the table each record lives in and audited as `columns.add`. Kaizen reads it through the
same name matching the cleaners' access uses; a unit without it is shown in the setup, not guessed.
Areas moved from a fixed list to `inspection_areas` (the built-ins seeded in the same walking order, so old
inspections read the same); an item's `unit_id` became `applies_to` + `unit_ids`. The seeded "Pool / hot tub
(if any)" item moved to a new "Pool & hot tub" area for Bobcat House and Amber Valley. Tested on the branch:
Amber Valley (house) got the house-only and pool areas, P2-1304 (apartment) neither; duplicate area names,
removing an area with items and a "some units" item with none picked are refused.

## §139 — Practice pages for the team (2026-10-12)

The owner wanted, from the SOPs of Inspections and Cleaners, a way to try the inspection, a repair as a
handyman with and without an account, and the cleaner's and helper's pages — in English and Spanish, for
everyone. Built as the same screens with example data and transports that keep everything in the browser,
instead of a sandbox in the database: nothing to clean up, nothing that can leak into Costs, the board,
Hostaway, Slack or Drive. The existing "View as cleaner" (real data, buttons inert) stays as it was. Checked
on a phone: all five load; an inspection walked to "Inspection finished — What it made"; the handyman accepts;
the helper's steps run without overwriting the phone's saved name.

## §140 — Practice pages reachable without a sign-in (2026-10-12)

The owner wanted to send cleaners and helpers a link to the practice page so they could see
and try their field view before the real one, without asking them to sign in. The screens were
already pure in-browser mock (§139), so the barrier was Cloudflare Access at the edge. The
cheapest door: live under `/crew`, which Access already lets through unauthenticated for the
token-link page. Two new paths, mapped in `App.tsx` before the team app: `/crew/mock` opens
the cleaner practice, `/crew/mock-helper` opens the helper practice. The hash form stays for
the SOP panel. No new Access policy needed, no secrets in the bundle; the mock data is
explicitly fake ("🧪 Practice House"), buttons do not reach any server. The handyman practice
has not been exposed publicly — add it under `/report/mock` if ever needed (same trick, `/report`
already bypassed).

## §141 — Helpers no longer report purchases (2026-10-12)

To avoid problems (money spent by someone outside the roster, with no account behind the link), the helper's
page drops "🛒 I bought something"; it still offers wrong / need / missing. `FieldReport` takes a `kinds`
list (the helper passes it without `purchase`) and `/api/report-link` refuses a `purchase` even from an old
open page. The cleaner's own page keeps it, and purchases still reach Costs through approval (§137).

## §142 — A check-in deadline on every clean the cleaner sees (2026-10-12)

The owner: cleaners ran late on a house that had no next check-in, so nothing told them when to finish — they
were lucky a last-minute booking came. From now on a cleaner always has a check-in to beat: **4:00 PM by
default**, shown on every checkout clean even when no guest is booked. When a same-day guest is confirmed it
reads "check-in confirmed at 4:00 PM"; when the real arrival is **earlier** than 4 PM (early check-in) that
actual time shows instead (the tighter deadline). A **late check-out** needs nothing added — the checkout
time, when the cleaner can start, is already shown. `checkInFlag` + `DEFAULT_CHECKIN` in `src/screens/Crew.tsx`
(CleanCard, UpcomingRow and the ICS export), labels `checkInConfirmed` / `checkInBy` in `crew-i18n.ts` (EN/ES).
Only on checkout cleans, not manual/extra ones, and not on past record cleans. The old `nextGuestAt` /
`nextGuestSameDay` labels stay for other uses.

## §143 — Two buttons on a task message; the first comment is the start (2026-10-12)

The owner, looking at a "To-do created" message on his phone: "ese Start no sirve de nada" and the
Kaizen button "se me hace innecesario". Both were right for different reasons. **Kaizen ↗** was a link
to `appUrl` — the app's front door, not the task — so it spent a line of a phone screen on a trip the
person still had to finish by hand; there is no deep link to a task today (the app's `#t=` are the crew
and report tokens), so it went rather than became one. **▶ Start** was not dead — `in_progress` is a
real status, it mirrors to Hostaway and the daily task check reads it, and the record shows ten moves
into it, by three people, the last that same day — but on the message that announces a task was *just
created* nobody marks "I started" a second later. His rule: "el primer comentario, update o cambio es
equivalente a start". So a comment on a `pending` or `confirmed` to-do now moves it to `in_progress` on
its own, in `/api/todos` action `note` — the one door every comment goes through, from the app, from a
Slack thread and from the task pop-up — with the status line on the timeline and the usual push to
Hostaway. Nothing extra is said in Slack (the channel notice is only for closed / reopened / assigned).
The field already worked this way: a vendor's first "before" photo starts the order (§137).
`taskMessage` now carries ✓ Complete and 💬 Comment (↺ Reopen when closed) and no longer takes
`appUrl`. ▶ Start stays where pressing it is a deliberate choice rather than clutter in the channel:
the task pop-up (`card_start`) and the ⋯ menu of `/kaizen tasks`. A field change (a due date, an owner)
deliberately does **not** start the work — assigning is not beginning.

## §144 — Start off the task card too (2026-10-13)

A follow-up to §143: the owner, once "ya sirve" (the comment pop-up problem was something else, not
this), asked to drop ▶ Start from the task pop-up as well — same reasoning, narrower this time (he
chose only the card, not the `/kaizen tasks` menu or the "Manage" pop-up). The card's own comment box
sits right under the buttons and goes through the same `/api/todos` action `note` that starts the work
on its first use, so the button said nothing the box below it does not. `card_start` dropped from
`taskCard` and its now-unreachable handler in `/api/slack` removed. Left alone: the ⋯ menu of
`/kaizen tasks` and the "Manage" pop-up, where there is no comment box on screen to do the job instead.

## §145 — Stale buttons scrubbed off the 30 already-sent task messages (2026-10-13)

The other half of §143–144: the buttons were gone from new messages, but the ones already sitting in
#kaizen-ops still showed the old ▶ Start / Kaizen ↗ — harmless (Start still worked, Kaizen ↗ was already
a no-op) but visual clutter, same complaint that started this. Doing it right needed reading each
message's live blocks first, so only the dead buttons left and nothing else about the message changed —
the bot had no scope to read a channel's history at all (§136's note, now wrong). The owner added
`channels:history` to the Slack app and reinstalled it; a one-off script (`conversations.history` on
each `slack_threads` row for `subject = 'task'`, `chat.update` with `task_start` / `open_kaizen` filtered
out of the actions block, same text and everything else untouched) ran once against the 38 on record:
30 updated, 7 already clean, 1 gone (deleted or too old for the API). Script deleted after. Reading a
thread's replies (`conversations.replies`) is a different call this was never meant to enable.

## §146 — An inspection's repairs become ONE work order, not one each (2026-10-13)

The owner, looking at the Repairs step on the practice flow (3 findings, 3 separate work orders): "las
ordenes de trabajo podrían ser únicas o separarlas. si hay 10 arreglos que pueda hacer alguien pues mejor
hacerlos [juntos]." Asked whether to let the team pick which findings combine (a checkbox per finding —
real in his own example, where two findings needed a gas license and one did not) or always combine: "creo
que está bien todo como una única, y luego puedes separar y cambiar" — always one, split apart by hand
afterward if a repair turns out to need its own vendor. So repairs now follow purchases' own pattern
(§133): `repairList` (`src/lib/inspection.ts`) returns ONE work order for every repair finding of the
run, a sub-task per repair plus "Assign and schedule" at the end — nobody is on the combined order yet.
One finding alone is untouched: same single work order as before, titled and worded identically (verified
by test — `repairList` delegates to `workFor` in that case). `functions/_lib/inspection-run.ts`'s
per-finding loop became one grouped insert, mirroring the purchase block line for line. The review step's
copy and the finish screen's summary now say "1 work order" / "1 work order for N repairs" instead of
"N work orders, each with…". Not tested against a live Neon branch — Practice House's inspection is a
pure in-browser mock (`src/screens/Practice.tsx`) and does not reach `/api/inspection-run`, so this went
in on the pure-function tests, tsc and build, plus the established confidence of mirroring the purchases
code path exactly; worth a real multi-repair inspection before trusting it on a unit that matters.

## §147 — One access/parking structure for every unit (2026-10-13)

The owner wanted every unit's rules and access in the same fields, blanks allowed ("los llenamos"), so an
AI can read and keep them later. The three Units tables (Cortland_Legacy, Houses, The Links) had the same
columns with different types (codes as number lost leading zeros), a `closet` column used three ways
(a code in houses, lease notes in Cortland, empty in P2) and a typo duplicate `clener_code`. Done by a
one-off script (backup of columns + records taken first; one `repo_audit` row per table, codes never
logged): the block in repository.md. Decisions: closet ≠ storage — a house has its supply closet inside
(`closet_code`), an apartment uses the building's shared storage, already a row of its own table, so
`storage` is a reference to that row, not a copied code. `admin_code` / `backup_code` became secrets in
place (47 values encrypted; P2's admin_code "fob" was a label, dropped). Cortland's closet text moved to
`lease_notes`. Prefilled from what the owner stated: P2 apartments street parking free, covered parking
$25/night, lost fob $200 (the P2 fob costs more to replace — kept apart from the $600 of Cortland/Houses,
prefilled on the 12 active listings whose house rules say so). P2 parking goes in the Hostaway
description, not house rules; early check-in/late check-out ($20/hour, only after payment confirmed
through the Resolution Center, else 4 PM / 10 AM) goes in house rules — the P2 parking text was appended to the 8
P2 listings' `description` (read back, before/after in `listing_text_changes`); house rules: the early check-in / late check-out clause is in all 21 active listings — the 12 that had it
got the Resolution Center sentence after the late check-out item, Bobcat and the 8 P2 got the full clause
(4:00 PM / 10:00 AM, no Sunday line); P2's lost fob went $110 → $200. Read back, before/after in
`listing_text_changes`. The 12 older clauses still say check-in is 5:00 PM on Sundays (left as written). Audit with the gaps: `../access-rules-amenities-report.md`.

## §148 — Units filled from the owner: Wi-Fi with account #, Cortland storage, house POCs (2026-10-13)

The owner pasted the Wi-Fi list (AT&T account #, network, password) and the contacts of the house managers
and landlords. Cortland's `wifi_network` / `password_2` held junk from the Monday import (dates; the password
column was typed number) — replaced, `password_2` made text. New text columns in the three Units tables:
`internet_account`, `manager_contact`, `landlord_contact` (houses have a manager or an absent landlord instead
of a leasing office: "dejar el número y contactarlos", the POC). Cortland has ONE storage (S13) → every
apartment row points to it; houses' storage stays blank; P2 pending. The list disagrees with Hostaway's
Wi-Fi on 5 listings (repository.md open items) — Hostaway is what guests and cleaners get first, so it
needs the owner's word before it is changed. One-off script, backup first, audit row per record.

## §149 — Repository ⇄ Hostaway check: Wi-Fi and guest cleaning fee (2026-10-13)

The owner: "una sección simple para validar que el wifi haga match o actualizarlo si no; lo mismo ver que
tengan los mismos cleaning fee para accounting; déjalo abierto para añadir más datos". Repository →
"⇄ Check against Hostaway": active units × CHECKS (`src/lib/repo-checks.ts`, pure and tested), each side
shown, and two ways to agree — copy Hostaway's into the record, or send the record's to the listing
(confirmed in place, read back, logged in `listing_text_changes`). Kept generic on purpose: a check is a
list of (Repository column, Hostaway listing field, text|money); the next one is one entry. Capitals-only
differences are their own state (an SSID is case-sensitive, but the owner left P2-4212 that way).
"Cleaning fee" here is the GUEST charge (Hostaway `cleaningFee`, revenue) — not `units.cleaning_fee`, the
cleaner's pay; a new Repository column `cleaning_fee` holds it, baseline copied from Hostaway, so a later
change on either side shows. Used on real data the same day: "créele a Hostaway" → 8 records took
Hostaway's Wi-Fi through the screen's own endpoint; P2-4315 was sent to Hostaway (it showed 4212's
network) and read back. New lib function `updateListingFields` (hostaway.ts): partial PUT + read-back.

## §150 — Inventory by place; an order is not a purchase (2026-10-13)

**Owner:** supplies are kept only in places — a building's storage or a house's own closet — never in each
unit; each unit draws from ONE place, changeable per unit (all of P2 → S1105 today; maybe one central
storage later). Nothing may assume one storage per building or one global storage.

**One source for the assignment: the Repository's `storage` column** (§147). It names a Storage row (S13,
S1105…) or, for a house, **the house's own name** — its closet (the owner preferred that to "blank = own
closet": explicit, and a house can later point to a central storage). Blank = ▲ no place. `supplyPlace`
(src/lib/unit-access.ts) looks the name up in the unit's table first, then in EVERY Units table — so a
cross-building storage needs no code (the Repository's `ref` column still only offers the same table; a
central storage across buildings = repoint that ref, or a Storage row in the table). Places =
Storage rows + places active units draw from (`inventoryPlaces`); key = the record `table/ROW-id`.
Filled 2026-10-13: 8 LP → "S1105 Storage (stock)", 9 houses → themselves; Cortland was already S13.

**Moves carry their place** (068: `inventory_moves.place`), written when they happen — moving a unit to
another storage leaves its past where it was. `taken` comes out of the unit's place and still names the
unit and the clean. A unit with no place still records (place NULL, shown "▲ No place") — the cleaner's
step 2 is never blocked. Existing rows (6, all test: 5 `missing` at Preston Vineyard → its closet, 1
`taken` P2-4315 → S1105; none had unit_id NULL) were filled by a one-off script.

**Per clean is an average (owner):** what cleaners reported taking ÷ every clean that answered step 2 in
60 days ("nothing" included — `unitUses(…, answered)`), per unit wherever it took from; the item's
estimate only until 3 reported cleans. A place shows the average over the units it supplies now.
**To order per place** = Σ its units' (per clean × cleans in 14 d) + its minimum − its stock, once counted.
Minimums per place (068: `inventory_place_mins`), else the item's.

**The cleaner's step 2 names the place:** "🧴 What I took from S1105" / "from the closet" (EN/ES), with the
code (a storage's closet code or lockbox; a house's closet code — never its door lockbox), sent inside
`UnitAccess.supplies` on the same rules as the door codes; the label alone for other days (`page.places`).

**Order ≠ purchase (owner, 069).** The ORDER is the shopping to-do, a line per ITEM saying where it goes —
one place or split ("⑂ split", 🔍 to add any item); its lines are kept (`inventory_orders`). The PURCHASE
is what was really bought: Inventory → 🧾 Record a purchase, from an open order (filled in) or from
scratch, with the total and the receipt → a `purchase` move per line and place (`purchase_id`) + one
Restock expense (`purchase-<id>`; a house's if all went to one closet, else shared) + a note on the order.
The team's per-place "Bought" move is gone (one way in). The inspector's 🛒 Purchase has the same 🔍:
a supply and how many (069: `inspection_checks.supply_id/qty`), so the inspection's to-do is an order
filled in, to the unit's place.

**Cleaners speak, the team records (owner).** "I bought something" is now free text + total + receipt
(`fieldPurchase`): a pending field expense, no stock. It is approved ONLY by recording it in the inventory
(Operations → Cleaners → "Approve — record in inventory": items and places) — that purchase is its stock
and cost. What a cleaner reports on one clean — a need, something missing, something bought — is ONE
to-do "From the clean of <unit> on <date>" (`todos.clean_key`), each report a sub-task, the to-do taking
the most urgent priority; a sub-task added later is mirrored, not announced again. "Something is wrong"
stays its own to-do.

**Incident:** the first `npm run migrate` meant for the test branch ran against production (the branch URL's
`&` broke `source`; `--env-file=.env.local` filled the gap): 068 landed in production early — additive
(nullable column, index, empty table), read by nothing then. And a test order on the branch was mirrored
to Hostaway (task 16400930) and announced in Slack, because a branch copies the account's credentials.
Lesson: pass a branch's URL with `node --env-file=<branch file>`, and switch the branch's
`hostaway_tasks` off and its Slack token to NULL before testing anything that makes to-dos.

Same day, the owner on the field menu: "Something is missing" and "I need something" confused cleaners —
merged into **🧴 Request supplies** (their own words + urgency; a sub-task of the clean's to-do, titled
"Supplies requested: …"). The menu: ⚠️ Something is wrong (broken, damaged) first, then 🧴 Request supplies,
then 🛒 I bought something. The field no longer sends `missing` (the server still reads it for old rows).

Then (owner): the three are different things, so THREE to-dos per clean, not one — each problem its own, one
"Supplies requested" and one "Bought" per clean (070 `clean_group`), and each can carry its purchase order
(To order → "For" a field to-do). And "no hay": in step 2, a folded "❗ Something not there?" with chips —
what was not found is marked ⚠ at the place (never zeroed: they may not have seen it, the record may be wrong)
and requested at once; the team validates the stock and/or orders.

Then: checklist items bought on failure carry a preset supply (071) so the inspector only says how many;
and Practice gained 📦 Inventory — the real Inventory screen over an in-browser transport, for the team.

## §151 — SOP library cleaned up and extended for an AI assistant (2026-10-13)

**Owner's goal:** get the SOP library ready for an assistant (@Kaizen in Slack, eventually) to answer
"how do I…" from it, so he asked for: remove TEST / anything that could mislead a future AI; add format
only where it actually helps the assistant; draft the SOPs that were missing.

**Deleted (soft, `deleted_at`/`deleted_by`, kept in the DB):** SOP 7 "TEST — delete me" (published, in
Claims and Home); sections `test-section-n` and `check-in-test` (no SOP used them); SOPs 16–21 — two
drafts ("Supplies, problems and your team's link" EN/ES) and four never-published duplicate iterations of
the crew step-by-step, all stale against the §150 model (single "Bought", no Request supplies, no
per-place "What I took from…", no ❗ chips).

**Rewritten** (version bumped, a `sop_versions` row each, still `draft`): #14 Inspect a unit (069/071:
purchase now carries a supply + quantity); #15 Keep the supplies counted and ordered (full rewrite —
places not one storage, Order ≠ Purchase, 🧾 Record a purchase, per-place minimums, field-purchase
approval); #10 Cleaners' pages (added the "Approve — record in inventory" step the team was missing);
#22/#23 Your clean step by step EN/ES (the real report menu — ⚠️ Something is wrong · 🧴 Request supplies ·
🛒 I bought something — and the per-place "What I took" + ❗ chips, instead of the old single "Bought").

**Format, no schema change.** Considered a migration (two new columns, `rules` and `system`) vs. two
fixed headers inside the existing `body` field — chose the headers: an assistant reading `purpose`,
`trigger`, `steps` (already structured) plus `body`'s last two sections, in a fixed order and only when
they apply — "## Rules" (if → then) and "## What the system does" (automatic behaviour) — gets the same
answer without a schema/API/UI change across the parallel sessions sharing this tree. Rule added to
CLAUDE.md and `docs/modules/platform.md`.

**8 new drafts**, one per screen that had none, grounded in the actual code (not invented): #24 Read the
month's cleaning record (`operations.calendar`), #25 Read the Notes log (`operations.notes`), #26 Rates
& rules (`operations.rates` — read-only; the numbers live in Setup), #27 Record a cost (`costs`), #28
Review pricing and apply a suggestion (`units`, `revenue`), #29 The handyman's work orders
(`operations.setup`, for the team — a vendor has no `sops` permission, same as a cleaner), #30 Add a team
member and set their role (`settings`), #31 Operations → Setup overview (`operations.setup`). Dropped two
of the owner's eleven candidates for having no matching screen or feature: "Inspector's field link" (the
`/report` link is the cleaner's *helper* link, already in #22/#23 — there is no separate inspector link)
and "Guest lifecycle" (nothing beyond #1 Check-in readiness exists for it today) — a fictitious SOP would
mislead an assistant more than the gap does.

**Published same day, all 24, at the owner's instruction** ("tu tienes acceso al código y el flujo,
publícalos para todos") — including the pre-existing backlog #1–#6 and #11–#13 that had waited since
§92/§96. Reviewed as published (`reviewed_at`/`reviewed_by` set), no content change, no new
`sop_versions` row (status-only, same as the API's own save logic). #1 Check-in readiness still carries
its own "## To confirm before publishing" note (the exact cut-off time for a missing signature) —
published anyway; flagged in the module doc for next time.
**Open for the Slack module:** @Kaizen should answer only from `status = 'published'` SOPs, filtered in
the SQL — moot today (all 24 are published) but matters the next time a draft is written.

## §152 — Mention replies went public (2026-10-13)

Reverted the §115 default. The owner saw a case in #kaizen-ops: Laura mentioned @Kaizen with text that
matched no command ("Alissa mid stay cleaning 2450 tomorrow"); Kaizen answered with the usual
"🔒 Answered privately" stub and an ephemeral "Make it a to-do?" only Laura could see, so nobody else in
the thread — including Juan, who replied "No" right under it — could act on it. Worse: a plain-text reply
in a thread (no `@Kaizen`) is never read by the bot at all (only `app_mention` is subscribed), so that
"No" was never saved anywhere, not even as a comment.

The owner's call: "la idea es que los demas podamos gestionar y comentar lo que se necesite pero pues
cosas como all help no" — everything the team can act on (tasks, today, claims, comments, the to-do
offer, new/repair/claim/cost forms, save failures) now posts as a normal message in the thread, same as
`all` always did. Only `help` and "you're not a Kaizen member" stay private (ephemeral, behind the
"🔒 Answered privately" stub) — nothing there for anyone but the asker to do.

`functions/api/slack.ts`'s `mention()`: split the old single `say()` into `say` (public, `chat.postMessage`
in the thread) and `sayPrivate` (the old ephemeral-with-stub, now only for `help` and the two `member.why`
checks). `all` no longer needs its own postMessage + ephemeral-fallback — it's just `say()` now. Buttons
(`newButtons`, `mention_new_*`) already key off whoever clicks, not the original asker, so making them
public is safe — anyone can open the form. No schema change, no tests changed shape (277 still pass).

## §153 — A plain thread reply is a comment too, no @Kaizen needed (2026-10-13)

Follow-up to §152 the same session: the owner, told that a reply under Kaizen's answer ("No", no
mention) is never saved anywhere — only `app_mention` was subscribed — said that's not what he wants:
"la idea es que si sea un comment" (he wants it to be one).

Added `message.channels`/`message.groups` to the bot's event subscriptions (new scopes
`channels:history`, `groups:history`), handled in a new `threadReply()` alongside `mention()`. It only
acts on a genuine threaded reply (`thread_ts !== ts`, no subtype, not the bot's own post) in a thread
Kaizen already knows (a `slack_threads` row for a task or claim) — anything else, including ordinary
chatter in a channel or in the cleaners' private channels, is a silent no-op. Text runs through the same
`commentFromMention()` the mention path uses (strips any `<@…>` and a leading "update:"/"comment:"),
saved via the same `k.comment()` → `via: 'slack-thread'` already used for mention-comments, so nothing
echoes back into the thread Kaizen just read from.

**Avoiding a double save:** a message that @-mentions Kaizen fires *both* `app_mention` and
`message.channels`/`message.groups` for the same event. `threadReply` skips any text containing
`<@botUserId>`, deferring to `mention()`. The bot's own user id wasn't stored anywhere (`auth.test` was
only ever used for the team name) — added `slack_config.botUserId`, fetched once on first use and
cached (`botUserIdOf()`), also captured on Settings → Slack → Test connection from here on.

**Needs the owner to reinstall the Slack app manifest** — new scopes and events only apply after
Slack → the app → App Manifest → paste → Save → Reinstall to Workspace (flagged in the module doc's
Open items). Until then nothing changes for §153; §152 (public mention replies) needed no manifest
change and is already live. No schema change; 277 tests still pass, `tsc`/build clean.

## §154 — Early check-in / late check-out reach the Hostaway reservation (2026-10-13)

The owner: a time changed on the board for one stay must be the time the guest sees. Read first (reservation
66996913): Hostaway keeps `checkInTime` / `checkOutTime` on the reservation as **whole hours 0–23**, the listing's
standard as `checkInTimeStart` / `checkOutTime`; some reservations already carry their own hour. The owner chose
whole hours only — the picker offers hours, the server refuses minutes — rather than rounding a time nobody agreed to.

The time goes after the response (`waitUntil`, live mode, like the Host Note): PUT with only the changed field, read
back; cleared → the listing's standard. Each attempt is a `stay_time_pushes` row (078) — the Notes log's "⇄ Hostaway"
line and the board's ⇄ / ⚠ / "not yet" beside the time; ⚠ offers "Send again". Saving never waits on Hostaway.

Tested on Amber Valley 66089538 (checkout 2026-10-14, late check-out the owner gave): Hostaway `checkOutTime` 10 → 16,
dates unchanged, log "⇄ Hostaway: check-out 4 PM". A 4:30 PM was refused with the whole-hours message.

## §155 — Repository ⇄ Hostaway by section; house rules = original + Adds (2026-10-13)

**Owner:** each unit's record in Repository should hold its Hostaway listing in sections — House settings, House
description, House rules, Fees — to compare and send either way; fill the Repository from Hostaway first, one
unit to test. Then, on the field map: the fees' explanations are not a Kaizen-only note but **Adds**: slots appended
at the end of the original house rules (pet fee, lost fob — "genera un texto que explique y lo añades"); everything
else the API has is mapped too, into a fifth section **Hostaway settings**, "por el futuro"; sections **unfold
sideways** in the table; Wi-Fi stays where it is, marked sync in the column title.

**Shape.** `CHECKS` grew from 2 to 50 (`src/lib/repo-checks.ts`), each with a section, and the section's name is the
column's `grp` (079) — so one word decides where a field sits in the check view, in the record panel (which
already headed groups) and in the grid (any group but Details folds into one column). The Hostaway side is now
the raw listing (`fetchListingsRaw`: `/listings` already carries texts, rules and `listingFeeSetting`, 1 MB / 1.3 s
for 29), read and written under Hostaway's own field names — the old mapped `HostawayListing` had none of the
texts. Kinds keep comparisons honest: hours (Hostaway 16 = "4 PM", a select in the Repository), bool ("0" is a
No, not empty), long texts (line endings and trailing spaces ignored; "they part at line N").

**House rules.** Hostaway has ONE text. The record keeps the original (`house_rules`) and four Adds; Hostaway should
hold original + Adds, numbered on from the original's last number. Copying back strips the Adds already in the
record off the end, so a round trip does not double them (if an Add was edited after it was sent, the old wording
lands in the original — fix by hand). Adds are drafted from the record's fees only where empty, into the
Repository; nothing reaches guests without the Now → After confirmation, which now guards BOTH directions
(the original instruction: guests see Hostaway; the record is what the team trusts).

**Not sent from here:** Hostaway settings (channel titles, policies, sizes — mapped to keep, `send: false`) and the
Insurance fee (a custom fee with its own endpoint, two rows: all channels + channel 2002). Markups and price stay
with Finance.

**Filled:** Preston Vineyard only — 42 fields copied through the endpoint (audited as local-dev, the visibly fake
dev identity), then 3 Adds drafted. They duplicate its rules 4 and 16 (pets — tiered in the rule, $150 in
Airbnb's pet fee — and the $600 lost fob): the owner picks which wording stays before House rules is sent.
SOP 33 written as a draft.
Then (owner): "lo de las mascotas borra ese pedazo para que no se duplique donde ya esté" — `draftAdds` no longer
drafts a pet Add when the original rules mention pets, and Preston's was cleared (audited, kaizen-os).

## §156 — The board reads the reservation's hours; a time change asks the cleaner first (2026-10-13)

The owner, after §154: the board showed 10:00 AM / 4:00 PM for every stay — fixed constants, never what the reservation in
Hostaway says — while people expect the time the guest was given. Now the board reads `checkInTime` / `checkOutTime` from the
reservations it already loads (no extra calls). Kaizen keeps its own copy only until Hostaway confirms the write, then lets
go, so Hostaway is the one source and a change made there shows. On the first read four agreed times appeared that the board
had been hiding (P2-4304 out 1 PM, P2-1201 in 6 PM, P2-4304 in 11 PM, Amber out 4 PM).

Every change now asks first (owner: always — even with no same-day guest, a last-minute booking can land on the clean):
who it was checked with, then save. A later check-out closes that night in Hostaway when nobody arrives that day (owner:
"if the calendar allows it, do it after the confirmation" — it does: `isAvailable: 0`, read back; reopened with 1, the night
came back as it was: price, minimum stay, status). The reminder goes to the cleaner's own Slack channel only (owner),
in their language; tested in #kaizen-task. Host Notes now carry a non-standard check-in hour read from Hostaway too.

Then (owner, same day): the description works like the rules — "una sección por descripción y rules… todo el texto
menos los campos que podemos después que se van al final"; the section unfolds to show those footer columns, and a
click on the whole text opens a pop-up, folded or not, marking what comes from the footer columns. So `COMPOSED`
generalizes the rules: main column + prefixed footer columns in column order, the team adding parts from the
pop-up (`units.addPart`, all three Units tables). And drag-to-fill in the grid, as in Excel. On data: "no cambies
nada fuera de lo duplicado" — only Preston's duplicates went (lost-fob Add; rule 13's repeat of rule 16); the
fill of the other 20 units was stopped by the owner.
Then: footer parts are no longer numbered ("no numeres las reglas… no se pierde el orden") — appended as written.
And the owner asked to fill every unit and check both sides: empty fields copied from Hostaway (nothing overwritten);
after, 827 checks same, 179 empty on both, 2 on purpose (P2-4212 Wi-Fi capitals; Preston's rules with duplicates
removed in Kaizen). Amenities: not wanted.


## §157 — Slack: "Add to…" in listened channels; SOPs from Slack; a free AI chain (2026-10-14)

The owner's boss: conversations in Slack (the Shan eviction, a judgment file posted to #kgp-team) should land in Kaizen
under their project without admin work, and a procedure explained once in a thread ("early checkout: shorten with no
refund first, then negotiate") should become an SOP so nobody asks again.

- **"Add to…"** — in the channels picked in Settings → Slack (`slack_config.addTo.channels`: #kaizen-ops, #kgp-team),
  every new message from a Kaizen member that is not in a thread Kaizen already knows gets a private, silent reply
  (`chat.postEphemeral`, `src/lib/slack-addto.ts`): "Add as comment to task ▾", "Add to something else ▾" (🛒 orders,
  🔧 work orders, ⚑ claims), ✕ Not this. A first guess by words (unit code 3, shared word 1, name prefix 1; ≥2 and
  ahead) gets a ✓ Add button. Adding saves "<author>: <text> — From Slack: <link>" as a comment, the files (to-do
  files / Drive + a claim comment), and remembers the thread (`slack_threads`): later replies there are comments by
  themselves (§153). **No model reads messages** — the owner: something that reads everything is money given away.
- **SOPs** — `@Kaizen newsop <title>` (a button: mentions cannot open pop-ups), `/kaizen sop <title>`, ⋯ "Make SOP from
  this" (manifest) open the §151 form (`src/lib/slack-sops.ts`); from a message it starts with the thread's words.
  Anyone saves a draft; only `sops.edit` publishes. `@Kaizen sops` / `/kaizen sops`: a button per section → list → read.
  Saved through /api/sops (versions, note "From Slack: <link>"); rules go to the body under "## Rules".
- **✨ Suggest** (only on a click) — `functions/_lib/ai-chain.ts`: the configured Gemini model, then
  `gemini-3.5-flash-lite`, then Cloudflare Workers AI (`[ai]` binding, free, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`),
  each with one retry on 503/429. Phones and emails are taken out first; the model is told to leave out what the
  conversation does not say. `accounts.ai_last` (081) keeps who answered or why none did. On 2026-10-14 every Gemini
  flash model answered 503 ("high demand") while flash-lite answered — the reason for the chain.
- **✨ grades and asks (same day).** The first real try ("shorten with no change in payout") gave a two-step SOP the
  owner called bland: an assistant reading it later would be as lost. ✨ now also returns `score` (strict: 1 point each for
  who/when, steps with their system, what to tell the guest, each likely answer, how it is closed) and up to 5 polite,
  specific `gaps` questions — never re-opening a decision the thread made — shown at the top of the form. What the person
  typed goes to the model too, so answering the questions and tapping ✨ again re-grades it (tested: 1/5 → 5/5). Owner is a
  role, never a name. The title skips a leading @mention.
- **Reading who decides (same day).** "Can we shorten?" + "as usual we shorten but with no change in payout" came back as
  "keep the payout unchanged" — the shorthand copied, the meaning lost (flash-lite answered; 3.6-flash was busy). Mostly
  the prompt: it now says who asks and who decides (each person's Kaizen role after the name, from their Slack email →
  `members`), has a short glossary (payout, shorten, Hostaway…), and must spell decisions out ("the guest is not refunded
  for the nights they no longer use"). Re-tested on the real thread: right meaning, graded 1/5 with the questions.
- **@Kaizen newsop in a thread (same day):** the button opens the form from that thread (its words, ✨ reads it); "write as
  sop", "make an SOP", "create sop" count as newsop (Derek wrote "@Kaizen write as sop").
- **@Kaizen help <question> (same day).** Alone, `help` is still Kaizen's help. With words, it answers from the SOPs in the
  asker's thread: published SOPs ranked by words (title 3, body 1), the top 8 to the AI chain, which must answer only from
  them and say whether they cover it `full`, `partial` or `none`. Full → the answer + "Read" per SOP. Partial → the same and
  "🙋 the SOPs don't say <missing> — explain it here" + 📝 Write it as SOP (the thread's form). None / no word match → the
  thread is asked. No model available → the closest by words, to read. Tested on the library: photos → "Your clean step
  by step"; add a task from Slack → "Kaizen in Slack"; refund an early checkout → none (the claims SOP only says how to log
  a refund request).
- **A general standard the team keeps (same day).** The grade was cut to the guest case ("what to tell the guest"); the next
  SOP may be how to record a charge. ✨ now grades against "## What a complete SOP covers" in the team's SOP "How we write and
  keep SOPs" (#6, new version): Scope, Steps (with where), Outcomes (every likely result has its next action), People (only if
  someone must be told — else covered), Done and recorded. Editing that section in Kaizen changes the grade (`standardFrom`;
  `DEFAULT_STANDARD` if it is gone). Tested: a shortening SOP and a laundry-cost SOP each got questions of their own kind.
- **🧵 Ask these in the thread:** with questions open, the form posts them in the source thread ("📝 Writing an SOP from this
  thread… could whoever knows answer here?"); they answer there and ✨ reads it.
- **Search words (082 `sops.keywords`):** the AI chain writes 12–25 per SOP (synonyms, shorthand, English and Spanish) when an
  SOP is saved in Kaizen or from Slack (`writeKeywords`, after the answer); written for all 27 on 2026-10-14. `rankSops`:
  title 3, keyword 2, text 1 — "el huésped se va antes" finds "Early departure or mid-stay clean".
- **Add to… confirms in the thread (same day):** on Add the private question is deleted and one quiet context line goes in the
  message's own thread ("📎 Saved to <x> in Kaizen by @who — replies in this thread are saved there too"); a failure stays private.
- **Add to… guesses better, for free (same day):** the guess comes chosen in its menu (✓ Add takes it; picking another adds
  that one; ✕ Not this). What the channel last added to in the past hour counts 3 by itself (`slack_sent` `addto:<channel>:<target>`,
  renewed on every Add) — a conversation keeps its topic ("the deputy will call me back" → the eviction). Work with activity in the
  last 3 days breaks a tie. No AI: the owner found it slow and no better for this.
- **Replies in a conversation are not all saved (same day, owner: volume, and a question per reply is heavy too).** A thread
  linked by "Add to…" is `slack_threads.via = 'addto'` (083): its plain replies are neither saved nor offered. **📎 on any
  message** (`reaction_added`, needs `reactions:read` + the event — manifest, reinstall) saves it to its thread's task/claim
  (✅ on it), or, outside a known thread, gives the reactor the private "Add to…". `@Kaizen <text>` in the thread still saves.
  Threads Kaizen posted (and `@Kaizen new` threads) keep §153: their plain replies are comments.
- **Words beat the channel's memory (same day):** "Test 2 Truvi" offered the towels (the channel's last target, 3) over Truvi
  (one word, 2). The memory now decides only when no word points anywhere, else it adds 1; one distinctive word (2) is enough
  to come chosen, if ahead of the next — ✓ Add still decides.
- **Below the message, and typos (same day):** a private reply sent too fast showed above the message it answers — the offer now
  waits 1.5 s. A word one letter off a target's word ("Tuvi" ~ "Truvi") counts as the word (`oneOff`, 4+ letters, not unit codes).
- **Big photos from Slack (same day):** a 24 MB phone photo of the court notice was dropped without a word (limit 15 MB).
  `slackFiles` now keeps Slack's own 1024-px copy of an image over the limit ("<name> (reduced)"); any file still left out is
  said in the message's thread ("⚠ 1 file not added to Kaizen…"). The missing photo was added to to-do #76 by hand.

## §158 — Redesign: one design system, tokens only (2026-10-14)

Owner's feedback: "it looks messy". Measured causes: 23 font sizes (10–12.5 px dominant), 13 corner
radii, three CSS layers re-declaring the base, black primary buttons competing with the selected
tab, a status green (#0ca30c) at 3.2:1 under white text, and a phone tab strip that scrolled sideways
and hid half the tabs. Branch `redesign` (UI only — no logic, API, data or migrations):
tokens (colour light/dark ≥4.5:1, a 9-step type scale named after Apple's text styles that steps up on
phones, 4-pt space, 4 radii, 3 elevations) and every px/hex in `index.css` mapped onto them; blue =
action for primary buttons; banners as a status rail; a bottom tab bar on phones (4 + More); 44 px
targets on phones. Kept on purpose: light by default and the day/night switch (§20). The full write-up
and the per-module changes: `docs/design-system.md`, `docs/redesign-report.md`.

## §159 — Work: one anatomy, one life cycle, what opens how (2026-10-14)

Owner: tasks, sub-tasks, work orders, purchase orders and claims read as a mess — too many symbols and colours,
unclear how they relate, and Slack must say the same. Decided: one row shape for all (title + one context line,
a 2 px category bar, colour only on words); one life cycle (Scheduled → In progress → Done / Cancelled; orders
Ordered → Purchased; claims Open → In progress → Done) — "Pending" and "Confirmed" were both "not started";
related items of another kind open in a pop-up, same-kind children stay in place; explanations behind a hover,
entities (listing, owner) as links that filter. A cleaner's request becoming a purchase order is the same item
moving from Tasks to Purchase orders (already how it worked) — no second row. UI and words only; Hostaway
statuses unchanged. See `docs/design-system.md` › Work items.
Round 2, same day (owner): "Scheduled" → **Open** (moves to In progress on a comment or when something inside is done);
the listing is not repeated in titles; sub-tasks are born and stay inside their parent; an inspection's repairs are work
orders inside a work order, with no "Assign and schedule" to-do (it was the same job written twice); to-dos can be
**merged**; manual cleans can be changed; flags are icons with the word on hover; "n to-dos" on the board opens that
unit's work; the desktop navigation is four sections and "More", like the phone.
Round 3, same day: Home's pills removed (they repeated the cards); the board's flags in fixed slots; Operations' top
reduced to the days and the gear; tablet/desktop navigate from a sliding side rail with Operations' views in it.
Round 5, same day: purchase orders from the moment something is asked (cleaners, inspectors, anyone from Home); the
asked words are the description, ✨ builds the cart with the AI, "!" says what is already on hand. Round 4 had made the
gear an icon alone, put the date in the menu (the owner says the time is Central — the board still computes New York;
a separate change to agree) and stopped the rail sticking open after a click.


## §160 — Home without noise; work opens in a side panel (2026-10-15)

Owner: Home's To-dos card repeated itself (a summary line "X overdue, Y today, Z urgent" over pills that already
carry ▲) and "Show N more" buttons hid rows behind a click. Now the card's header is the title, the count, the "?",
**All ↗** (to Operations → To-dos) and **+ Add** (adds to the pill you are on; none on Approvals). Urgency lives in the
**Now** group and the ▲ on a pill. Every Home feed scrolls inside a fixed-height box (`--feed-h`, scrollbar hidden) —
no folding, no endless page. Phone: the module strip and the pills swipe; ✓ / ✕ are 44 px.
Operations → To-do: opening an item no longer expands the list (the accordion pushed everything down and lost the
place). It opens in a **slide-over** (`SlideOver.tsx`: half the screen on desktop, all of it on a phone); the opened
row is highlighted. The comment box is docked at the panel's foot (`useDock` portals `Timeline`'s form there). The
four filter selects moved into one **Filters** popover with a count; Open work / Done log share its row.
SOPs: drafts "Home: the day at a glance" and "Work a to-do in its side panel" (`scripts/seed-sops.mjs`, inserted
2026-10-15) — to publish after the owner reads them.

## §161 — Summary / Edit; status buttons are not "close" (2026-10-15)

In the panel an item is one line — `status • urgency • listing • dates • owner` — and **✎ Edit** opens the fields
(`TodoForm startEditing`). Each sub-task inside is a one-line row; its fields open only with its own ✎ Edit (clicking
the line does nothing), in place — never a second panel. The description is edited by clicking it (two Edits read
as one too many). Files: the size limit is an ⓘ tooltip; who added a file and from where is the file name's tooltip.
Owner: ✓ and ✕ in a work header are the item's own done / cancel, so ✕ must never mean "close the panel". The header
keeps **✓** and **⋯** (Mark as done, Cancel it, Register as a claim, Merge into…, Remove…) — a cancel is two clicks,
never a stray one — and **Close →** at the far right; Esc and the dimmed list also close it.

## §162 — Claims & upselling; work orders look like work orders; photos stay in their comment (2026-10-15)

Owner, from a claim card (P2-4308 · Missing Fob) and a to-do's "More: kind, claim, cost":
- **Claims & upselling.** A pet fee or a late check-in is the same case as a claim (asked, received, sometimes work
  behind it), so the screen, nav and tab are "Claims & upselling" and the kinds are grouped Claim / Upselling
  (`UPSELL_CATEGORIES`: Pet fee, Early check-in, Late check-in, Late checkout, Extra guest, Other upsell).
  A reservation **alteration is not upselling** — its price is part of the reservation and counted there — unless it
  was collected through the Resolution Center or no price was recorded on the reservation (SOP #3 rule, v3).
- **Money on a case:** `requested` (new column, migration 086) and `refund` (shown "Received (refunded)") are typed;
  **Repair work** is not: `/api/claims` sums, over the case's to-dos (sub-tasks carry the claim), the cost (or a work
  order's estimate until there is one) plus `inventory_purchases.total`; cancelled work counts nothing. The client
  sums the same way from the live list (`workCost` → `bought`). The old typed `repair_cost` was what had been claimed —
  copied into `requested` (claims 4, 7, 8); the column stays until the deploy, nothing writes it (drop it later).
  The "use $X" button is gone. Slack's claim card shows Requested / Received.
- **A purchase order from a claim:** "+ Purchase order" beside "+ To-do / + Repair" in a case's work (`NewOrderForm`
  with the claim's listing; `asOrder` + `claimId`). `/api/todos` now says per row `order` (the openOrders rule) and
  `purchaseTotal`, so a claim's list knows its orders without the inventory read.
- **Purchase orders take sub-tasks** (what is bought may need installing): the order's purchase form and the
  "+ sub-task / + work order" row show together.
- **A to-do has no kind and no cost:** the Kind switch and Cost are gone from the open item; "More" keeps Claim and
  the Hostaway link. A **work order** shows its own group in the fields — Vendor (a registered one from the directory
  or any name), Estimate, Cost, Charge to owner — and its summary line says vendor and cost. Work orders #67 and #80
  (made by inspections with the checklist's words as title) renamed "Replace the missing pantry door knob" /
  "Repair the broken sofa bed"; no vendor set (not required).
- **Photos stay in their comment.** A Slack reply with files in a task's or claim's thread (and "Add to…" of a message
  with files) is now ONE comment: the words, then a line per file — `📷 name: <Drive url>` for a photo, `📎 name: <url>`
  otherwise (`commentFileLines`, `Kaizen.commentWithFiles`). The timeline shows the photo inside the comment through
  `/api/comment-image?id=` (Drive read with Kaizen's token; only an id a comment names). The to-do's Files are for what
  is attached to the to-do itself — the message it was made from, the 📎 box.
- **Round 2 — the money is Finance's (owner, same day: "how does this feed the costs?").** Before: finance read no claim
  at all (`/api/portfolio` returned them, nothing used them) — no double count, but no reimbursement or upsell in profit
  either. Now: the **Claims nav tab is gone**; Operations follows cases in To-do (Claims & upselling tab) and sees only
  their **Repair work** (maintenance — its work orders and purchases already write their own expenses). The figures
  (requested, received = `claims.refund`, kind) live in **Revenue → Claims & upselling** (`ClaimsMoney`,
  `/api/claims-money`, permission `claims.money`, admin only by default): totals for claims (received of requested,
  recovery %, repair work, net = received − repair work) and upselling (received by kind). `/api/claims` and Slack no
  longer read or write money (Slack's claim form lost "Refunded ($)"). **Received counts in Revenue's net** as
  `otherIncome` (`IncomeRow`, `incomeIn`; `unitMetrics`/`portfolioMetrics`), dated `COALESCE(resolved_on, occurred_on)`
  — never in revenue, ADR or RevPAN. Repair work is never added to Costs again. Claim #9 ("Charge early check in Quest",
  $60 in `refund`) was already used as *received*: kind set to Early check-in, requested $60. SOP #3 v4.
- **Round 3 — Slack, less noise (owner, same day: "mucho spam").** The daily messages stay as they are. Something
  NEW (to-do, repair, purchase order, claim, upsell) is ONE message in its channel; everything after — done, cancelled,
  reopened, any status change (now told too, `TaskEvent 'status'`), an owner, Hostaway, sub-tasks, comments — is a
  one-line reply in that item's thread saying who (`threadLine`), and the first message is redrawn with where it stands
  (`chat.update`; a person's message a task was made from is left as is). Before, `notifyTask`/`notifyClaim` posted a
  NEW channel message for every event and moved the item's thread to it. The `via: 'slack-message'` gate went: a
  button's change is a reply now, not a second message. Work with no thread yet gets its one message on its first news.
  Made in Slack in another channel (or a DM) → also announced once in the tasks channel (that becomes its thread).
  `@Kaizen order <what>` (also buy/purchase/compra) and "+ Purchase order" on the offer make a purchase order like
  `new`/`repair`; "+ Claim / upsell"; an upsell's message and card say 💲 Upsell. **"Open in Kaizen ↗"** (`kaizenButton`)
  on every task/claim message and card, and the unbought modal, links `/?todo=N` / `/?claim=N`: App opens Operations →
  To-do, the item's tab and its side panel (a closed one in the pop-up) — for what Slack cannot do. "Add to…" unchanged.
  Validated with a fake Slack + database (`functions/_lib/slack.test.ts`), not against the workspace. SOP #8 v17.

## §163 — The gear joins the views' line; the done log folds into Closed (2026-10-15)

Owner: on a phone the dark gear floated alone over the views' strip — it should look like the other controls, with the
strip to its left. And on To-do the Open work / Done log switch took a whole row for something used only to audit.
Now: the gear is a light, bordered control (strip style on a phone, sharing its line); the done log is a chip inside the
"Closed in the last 14 days" section, with its own Filters popover and Export CSV; the open-work Filters moved to the
tabs' line. Nothing changed in the API or the data.

## §164 — Field work aligned: the team decides urgency; orders hold their lines; repairs named by the finding (2026-10-15)

Owner, after the push of §162/§163: drop the obsolete column, check that what the field creates (cleaners, helpers,
inspections, inventory) fits how work is shaped now, and stop asking cleaners how urgent a problem is.
- **`claims.repair_cost` dropped** (migration 087) — checked first: no reader in src/functions/scripts on origin/master
  (c906e17 deployed), no view depending on it, its 3 values already in `requested` (086).
- **Urgency is the team's (owner).** The cleaner's/helper's report form no longer asks it (`FieldReport`, i18n strings
  gone). A problem comes in **high** (a request joins its clean's order at medium) with a high **"Validate the urgency"**
  sub-task due today (`URGENCY_CHECK`, `askUrgency` in inventory.ts). Its Slack message asks "⚑ How urgent is it?":
  🔴 Urgent / 🟠 High / Medium / Low (`urgencyAsk`, `task_urgency_<p>`) and "🔧 It is a repair" (`task_make_repair`).
  `/api/todos` action `urgency` → `applyUrgency` (functions/_lib/urgency.ts): **urgent = due today; high = due the
  checkout of the stay in the unit now or next** (Hostaway, not the stay leaving today — `urgencyDue`, src/lib/todos.ts),
  that stay attached to the to-do; medium/low = no date. The check sub-task closes with what was decided; a line in the
  thread says it and the message is redrawn without the question. Setting the priority in Kaizen answers it the same
  way (a date set by hand in the same save is kept). Checked on P2-4308's real stays: high → Oct 18, Reimundo Chavez.
- **A to-do can still become a work order** — "Make it a work order" in the panel's ⋯ (and Slack's button): a field
  problem that needs a fix gets its vendor and cost. The only kind change left (§162 removed the switch).
- **Purchase orders hold their lines, not a sub-task per item** — Inventory's "Buy supplies", "Low stock at …" (low
  items listed in its description, read back to list each once) and an order added to a field to-do. Inspections already
  did this (§159). Sub-tasks stay for other work (installing what is bought).
- **Inspection repairs are named by the finding:** "Missing one knob — the pantry door (Kitchen)" instead of
  "Kitchen: Cabinet doors, drawers, handles and countertop — …" (`repairTitle`); the checklist line is in the description.
- SOPs: #22/#23 (cleaner page, EN/ES) v3 — "the team decides how urgent"; #8 (Slack) v18 — the urgency buttons.
- **Round 2 (owner, same day): no sub-task.** A "Validate the urgency" sub-task per report would fill the urgent list
  with work that is not work. Instead a flag, `todos.urgency_pending` (migration 088), set by a field problem/request
  (which comes in at medium); cleared by `applyUrgency` or a priority set in Kaizen (row shows "Urgency to set"). The
  question lives only in Slack: on the to-do's #kaizen-ops message, and in the cleaner's channel **privately to ops**
  (`askOpsPrivately`: `chat.postEphemeral` under the report to each channel member who is not a cleaner or the bot);
  an ephemeral answer is replaced by what was decided. The team's news and the redraw go to the #kaizen-ops thread
  (`notifyTask` prefers it) — the cleaner's channel keeps the cleaner's own words. **High with no check-in within 5
  days → due 5 days from today** (`HIGH_EMPTY_DAYS`). Tested in #kaizen-task with the real token and P2-4308's stays
  (high → Oct 18, Reimundo Chavez attached), then the test to-do and its messages deleted. Buttons clicked in Slack go
  to the deployed code: they work once this is pushed. SOP #8 v19.

## §165 — Inventory: Storage and Houses apart; new items from a receipt corrected (2026-10-15)

Owner: counting and ordering everything in one list is overwhelming, and furniture is never in a storage — it is in
the house. Orders must be able to go to the house or to the storage, without one huge list. And when a purchase brings
something new (by unit, kit, pods…), the person must be able to correct what the AI read: the name, how it is counted,
how many.

- **Two views, one model.** Operations → Inventory has **Storage · supplies** and **Houses · furniture** (chips; the
  viewer's choice remembered in localStorage). A house = every active unit with a Repository record, its place key =
  that record (`inventoryPlaces().houses`, `src/lib/unit-access.ts`). A house that keeps its own closet is ONE key
  shown in both views: supplies under the closet, furniture under the house — the item's `kind` separates them, so no
  migration and no stock moves. Overview places now carry `view` ('storage' | 'house') and a house its `supplies` key.
- **What a view lists:** its own kind, plus anything of the other kind that has a record at that key (bought or counted
  there before) — nothing recorded disappears. Houses have no per-clean columns: need = 0, to order = minimum − stock.
- **Where lines go:** one grouped picker (Storage, then Houses: "Bobcat · supplies at S13", "Napa Valley (house +
  closet)"). Picking a unit in "Goes to" sends its furniture to the house and its supplies to the place it draws from
  (`destFor`); each line can still be pointed anywhere. To-do orders, a cleaner's approval and inspection orders start
  from the unit's house the same way. Order/expense text says "the house" for furniture and "closet" for supplies
  (`placeWord`). An expense into one house (closet or house) is that unit's.
- **Server:** every place check uses `findPlace` (storages, closets, houses). Low stock reads both views of a key. A
  house's "how it looked" photos are kept as `<key>#house`, apart from its closet's. Slack's order form lists the houses too.
- **New items, corrected:** the receipt reader also returns `measure` and `furniture` for a line not on the list
  (`newMeasure`, `newKind`). A new line asks name, size, **how many**, **counted in** (datalist: unit, pack, kit, pod…)
  and **type** before "+ Add as a new item", with what the receipt said and what the AI read beside it. Every matched
  line's quantity is editable in place ("read 42" shows when changed). Items made in the form keep a "✎ new item" in the
  lines (`editItem` → `editNewItem`): name, size, counted in, type — refused once the item has any move (changing "pack"
  to "pod" under a recorded stock would change every number; Setup → Inventory edits those).
- Count sheet: "+ count X here" for an item of the other type (e.g. furniture in "S2101 Storage (furniture)").
- Checked read-only on production: 11 storage views at 15 supplies each (were 45 items), 21 houses; Napa Valley's 21
  furniture counts now under its house, its 9 supply counts under its closet.
- **Round 2 (owner, same day): supplies only in a storage; furniture moves.** Supplies outside a closet do not exist
  (used up); furniture can be in the house AND in a storage/closet. So a house's furniture got its own place key,
  `<record>#house` (`houseKey`), apart from its closet (the record key, supplies). Migration 089 moved what furniture had
  at a house record to `#house` (Napa Valley's 21 counts; order #69's two lines). The server refuses a supply into a
  house anywhere (`fitsPlace`: count, correction, order, to-do order, purchase, move); a supply's place picker has no
  houses; "Goes to" a house sends supplies to its storage or closet ('' if it has none). Storages and closets list their
  supplies plus a **"Furniture here"** section (what has a record there). **⇄ move** on any item with stock
  (`transfer`: two `adjust` moves "Moved to / from …", never more than the record once counted). The `#house` look
  suffix is gone (the house key is apart now).

## §166 — Live work: lists that follow everyone's changes, a bell for new work, saves that cannot overwrite (2026-10-15)

Owner: new tasks should notify whoever has Kaizen open, wherever they come from — and the real goal, tasks must not
stay static on a screen when someone else changes them. Saving over someone's change must be caught, show what they
changed, and let you merge or drop yours.

- **One counter in the database, not in the code.** To-dos are written by seven doors (app, Slack via the app's
  handlers, Hostaway's pull, field reports in inventory.ts, inspections, vendor pages, crew links). A trigger bumps
  `rev` from one sequence on every insert/update of `todos` and `claims` (migration 091) — a door added later cannot
  forget.
- **Polling, not sockets.** Pages Functions + Neon over HTTP hold no long connections; a Durable Object would need
  every door to tell it (the problem again). Every 10 s, only while the tab is visible, one GET returns two
  signatures (count + sum(rev); comments: count + max id) — sum moves on any update since rev only grows. ~10 s is
  live enough for this team. Cost note: a visible tab keeps Neon's compute awake.
- **The bell** shows new top-level to-dos made by someone else (server excludes `created_by = me`), a notice at the
  bottom with Open, a count until opened. Its list is per browser (localStorage) — a convenience, not a record.
- **Optimistic concurrency at save.** The open form sends only the fields it changed and the `rev` it was filled
  from; `UPDATE … AND rev = baseRev` — 0 rows → 409 with the row now and the last timeline author. The client merges
  three-way: only-mine kept, only-theirs taken, both-changed asked (Theirs / Yours per field) → Merge and save, or
  Cancel my changes. A version bump that moved no field (the Hostaway mirror writing back ids) merges silently.
  Done/Reopen on an item already there → "Already done by X" instead of doing it twice. Requests without `baseRev`
  (Slack, field links, Hostaway) behave as before.
- An open form not being typed in takes others' changes at once; one being typed in keeps every keystroke.
- Hostaway: the clock (`slack-cron`) now runs `pullAll` each tick so tasks written there arrive without someone
  opening a list.


## §167 — Claims & upselling joined to Operations and Finance: the plan, and phase 0 (2026-10-15)

**Owner:** the case card in Operations showed only Repair work — requested and received had moved to Revenue
(`claims.money`, §162 round 2) — "if Ops can't enter it, it doesn't work". Upsells showed no price. Claims pay less or
more than asked: the system must hold a gain or a loss.

**The model (owner):** Requested is an estimate. The cost is the case's work orders plus its purchases (`repair_work`,
as §162). Received is one field (`claims.refund`). Finance gets the difference: result = received − repair work, signed.
No double count: verified on production 2026-10-15 — no claim has costed work, no to-do has both a typed cost and a
purchase. Only a person typing the same money twice could make one; a warning is planned, not a formula change.

**Decided (owner's answers):** Ops (`claims`) enters Requested and Received on the case and sees its Gain / Loss;
Finance (`claims.money`) sees totals per unit and portfolio and can also edit, just in case — one source, no
confirmation mark. 'Refunded' becomes 'Paid'. When the repair was charged to the owner, the reimbursement is the
owner's except the difference: Kaizen's share = max(0, received − work charged to the owner). Claims #4 ($150), #7
($200), #8 ($50) are in progress with the platforms — left open.

**Phases:** 0 (this) the close date and the owner's repairs · 1 migration 092: `received_on` (income dated the day the
money was entered — Revenue and Finance's table on one rule; partial: the field is updated, the day moves with it;
reopening moves nothing), 'Refunded' → 'Paid' · 2 API: `/api/claims` reads/writes the money, rules in `src/lib/claims.ts`
(Paid needs received > 0; Dismissed with money refused; Resolved with requested > 0 and nothing received asks why) ·
3 Ops card (claim: Requested / Received / Repair work / Result; upsell: one "Price charged", "Collected how?" for an
alteration, SOP #3 rule) · 4 Finance (`ClaimsMoney` by `received_on`, per unit, signed result, owed to owner) ·
5 Slack (figures in the private card, none in channel messages) · 6 SOP #3 v5, docs. Reconciliation with platform
payouts: later, read-only, nothing written to Hostaway without the owner.

**Phase 0, done:**
- **The close day stayed put only by luck.** `/api/claims` filled `resolved_on = b.resolvedOn ?? today`, and neither
  `ClaimEdit` nor Slack's `claimUpdate` sends it — every edit of a closed case stamped today, moving its income into the
  edit's month (none moved yet: #9 was closed and edited the same day). `closeDate` (`src/lib/claims.ts`, tested) keeps
  the day while the case stays closed; a date sent wins; reopening clears it. Today is New York's (`todayIn`), not UTC's
  (after 8 PM UTC is tomorrow) — also for a new case's `occurred_on` and a to-do turned into a claim.
- **A repair charged to the owner is not Kaizen's cost** (owner, option a). `settleRepair` wrote it in Costs AND on
  the owner's statement in Hostaway, so Kaizen's net carried a cost the owner pays. Now Hostaway only; ticking the box
  on a completed repair takes it out of Costs ("Removed from Costs — charged to the owner"). No repair was charged to
  the owner (checked), so no row to clean. The checkbox's words say so. SOP #4 v3 at deploy.

**Phases 1–6, done the same day (owner: "go ahead … make sure it works"):**
- **Migration 092** (`092_claim_received.sql`): `claims.received_on` (filled for money already in: #9 → 10-14),
  `claims.collected_via` (Resolution Center / Not priced on the reservation / Direct), status 'Refunded' → 'Paid' (the
  CHECK too; a closed case with money became Paid — #9, with a line on its log), and the view **`claim_work`**
  (`repair_work`, `owner_work` per claim) — the repair-work sum had been written three times; /api/claims,
  /api/claims-money, /api/portfolio and Slack read the view. Dropping a todos column it reads needs the view first.
- **One way in for the money:** `saveCaseMoney` (`functions/_lib/claim-money.ts`) — Ops through `/api/claims`
  `action: 'money'` (permission `claims`), Finance through `/api/claims-money` POST (`claims.money`). Same rules
  (`checkClaim`): Paid needs received > 0; Resolved/Dismissed with money refused ("close it as Paid"); amounts ≥ 0.
  The day follows the money (changed → today NY, or the day sent; 0 → none). Every change is an activity line
  "Received $0.00 → $80.00 (2026-10-15)" — the team sees money now. The case's full save never touches the money.
- **The result** (`caseResult`, src/lib/claims.ts): owner's share = min(received, owner_work); kept = received − it;
  spent = repair work − owner_work; result = kept − spent, signed. Revenue's income is `kept`, dated `received_on`
  (`/api/portfolio`), so Revenue's "Claims & upsells" = Finance's "In net".
- **Ops (Todos.tsx `CaseMoneyBlock`):** a claim: Requested · Received (its day, "over requested") · Repair work ·
  Result ("so far" while open; Gain/Loss in words and sign, a loss in red; "to the owner"); "Close as Paid" when money
  is in and the case is open. An upsell: Price charged (= requested and received) · Collected how. The row's context
  line says "$80.00 of $150.00" / "$150.00 requested" / an upsell's price. `ClaimEdit`: the status/money mismatch
  shown before saving; a claim closed with nothing of what was requested asks "Why nothing came in" (a comment).
  `workCost` gives `owner` like the view.
- **Finance (`ClaimsMoney`):** strip Claims received (by received day; to the owner) · Recovery (cases raised) ·
  Claims result · Upselling · In net (= Revenue). Views Claims / Upselling / **By listing**. Rows: raised or paid in
  range, or open; inputs + the received day; result with the owner's share.
- **Slack:** the claim card (private) shows Requested / Received / Result, an upsell its price (`claimMoneyFields`);
  channel messages carry no amounts and a money change posts nothing (the owner's "mucho spam", §162).
- **Tested:** 358 unit tests (`closeDate`, `caseResult`, `checkClaim`, `workCost.owner`, `claimMoneyFields`, settleRepair
  with a fake database — an owner-charged repair writes no expense). End to end on Neon branch `claims-money-test`
  (credentials nulled) against `wrangler pages dev`: 22 scenarios (partial payment, refused closes, close day kept on
  edit and cleared on reopen, over-requested, upsell, owner-charged repair $100 + $120 received → $20 counted on its
  day, Finance's correction, Revenue income $325 = Finance "In net" $325, activity lines). Screens checked.
- SOP #3 v5 (steps: Ops enters Requested/Received; closing Paid/Resolved/Dismissed; Rules and What the system does) and
  SOP #4 v3 (owner-charged repairs) written at deploy.


## §168 — Handymen paid like cleaners, and payouts through Stripe Connect (2026-10-25)

**Ask (owner):** replicate the cleaners' system — a page per person with any dates and the team's edits — for the handymen,
coming from work orders; then get everything ready to plug in Stripe's test API. Choices: a page per vendor (not a
Movements-like list); Stripe is for **paying** cleaners and handymen (Connect), not for charging.

**What shipped (migration 099):**
- Operations → Handymen (`vendors` view). A vendor = a directory name or a name typed on a work order. A job = a work order
  with that name, dated by its NY completion day (open ones by day set / deadline / creation); pay = `cost_actual`.
  Invoice per `vendors.invoice_period` (`buildVendorInvoice`, number `KZ-V-<NAME>-<from>`, never colliding with a cleaner's).
- Edits as on a clean: flag (`pay_flag_*`, optional deduction or pay instead), correct (`pay_fixed` + `pay_note`; blank = back to
  the approved charges), not paid (`pay_void`, prefix "not paid by the team — "), add a job (completed work order, not mirrored).
  `decideFieldExpense` keeps a `pay_fixed`; `settleRepair` treats `pay_void` as not spent (Costs and the owner's Hostaway charge).
  Every edit writes a `work_updates` line. The handyman's page gained a Pay tab (EN/ES).
- Payment card under each cleaner's and handyman's invoice: state open / nothing / due / paid / changed; blockers said in words
  (period not ended, unpriced jobs, decisions waiting); "Pay with Stripe" (two-step confirm) or "Mark paid" (how is required;
  undoable). `payouts` has one row per invoice number; the server rebuilds the invoice before paying.
- Stripe (`functions/_lib/payouts.ts`, fetch, no SDK): key in Settings → Payments (`sk_test_`/`rk_test_` only; checked with
  /v1/balance; live refused in code). Express accounts per payee (`cleaners/vendors.stripe_account_id` + `stripe_mode`), made when
  the team asks for the setup link. The link the team sends is Kaizen's (`/api/report-link?stripe=<HMAC-signed, 30 days>`, already
  behind the Access bypass) — each open asks Stripe for a fresh account link (theirs last minutes) and redirects; return shows
  "You are set / Listo". Transfers: `Idempotency-Key = kaizen-pay-<invoice>-<cents>`. New permission `payouts`.

**Validated** on Neon branch `test-vendor-pay`: 59 API use cases (validation, charges vs pay set by hand, flags, not paid ↔ Costs,
periods, typed names, manual payouts incl. double pay / changed after paid / undo, a cleaner's payout, key refusals, forged link,
the handyman's own Pay). Not exercised: any call with a real Stripe key.

**Turning on Stripe test:** 1) Stripe dashboard (test mode) → Connect → get started (platform, Express). 2) Developers → API keys →
copy `sk_test_…` → Kaizen Settings → Payments → Save key (it is checked). 3) Balance → add test funds (card 4000 0000 0000 0077 makes
them available at once). 4) Operations → Handymen / Cleaners → Payment → "Get their Stripe setup link" → open it yourself with
Stripe's test data (SSN 000-00-0000, routing 110000000, account 000123456789). 5) Pay an ended invoice. Live: a code change
(settings.ts refuses `sk_live_`), the owner's decision.

**A handyman's own link (owner, same day).** "Copy their link" on Operations → Handymen copies `/crew#v=<token>`: their page
(work orders + pay) without signing in, as a cleaner's `/crew#t=`. It rides the cleaners' door — `/api/crew-link` with
`X-Vendor-Token` — so Cloudflare Access needs no new bypass. Unlike the cleaners' link (shown once, hash only), the token is
also kept encrypted (`vendors.link_token_enc`, in 099) so copying again gives the same link and one already sent keeps working;
"New link" replaces it, "Turn off" clears it. Only an active directory vendor's token opens.

## §169 — Calendar log: when a unit was blocked and opened (2026-10-27)

The owner asked to see when a calendar was blocked and when it was opened, "directly too" — changes made in Hostaway, not only
in Kaizen (Kaizen never blocks). Hostaway's calendar API has no history: a day carries `status` (available / blocked /
reserved), a `note` and counts — no time, no author (checked on real data). So the only way is to look and compare.

- Hourly, a year ahead, every unit in `units`. One string of codes per listing is the memory (27 rows, not 10k); only changed
  nights are written. Resolution is the hour; the row says the look before, so "between 2:05 and 3:05 PM".
- Its own call from the scheduler (`?job=calendar` on `/api/slack-cron`, already bypassed in Access): 27 calendar reads beside
  the clock's tick would break Cloudflare's 50-subrequest cap (§ 2026-10-15). Every query is one statement for all listings.
- Not more often: each extra wake keeps Neon's compute up (the 2026-10-24 quota outage). Hourly rides the existing wake.
- Who made a change is unknowable from Hostaway; the screen says so.

## §170 — Missing data: what each active unit still lacks, by severity (2026-10-27)
Owner: an auditor's view of the Repository — what is empty that matters (insurance, the AT&T account, …) for every
listing that is active, with how bad it is, on Home beside the check-ins; Hostaway sections stay read-only here.
- Read-only by design: it points at the record or at ⇄ Check against Hostaway (the only place a Hostaway write happens,
  confirmed before → after). Nothing new writes.
- Severity is what breaks without the field, not effort: Critical = a clean or stay fails; High = money, insurance,
  outages, guest-facing listing basics; Medium = slows someone down; Low = paperwork.
- Active = Hostaway's (`units.active`), not the Repository's Active column — a record marked Active whose listing is off is
  not audited; a live listing with no record is Critical.
- Closet code only for houses (P2 closets are not locked); POC for houses = manager/landlord, apartments = maintenance # or portal.
- Hostaway is read live each time (one listings call): after filling, ↻ must show it gone; a cache would hide that.
- Home: "Units in red" → "Low performance"; the module strip stays one row as a carousel with arrows (owner: two rows look worse).


## §171 — The pay check: a handyman's job done is validated in a sub-task (2026-10-28)

**Asked (owner):** tasks should be tied to the expenses and to the Handymen section for audit. Tim already priced his work:
that price should fill the to-do's estimate, and the cost once approved; photos should be seen from the task and from
Handymen. Then, refined: "when a job is completed, a new sub-task inside the same job to validate and confirm the pay, so it
goes on the invoice — nothing closes by itself; we know it was fixed, we look at the price, we register it, we validate it."

**Found on real data:** Tim had sent 9 charges ($320) on 8 completed jobs — all pending, none approved; every one of those
work orders had no estimate and no cost, so nothing was in Costs and his invoice read "not priced". The charges were only
visible in Operations → Cleaners / Handymen; the to-do showed neither them nor his 29 photos (only URLs in the timeline).

**Decided:**
- One "Validate pay — <vendor>: …" sub-task per top-level work (`todos.pay_check`, migration 104, one open per parent by a
  partial unique index), made/refreshed/closed by `syncPayCheck` after any change in any door. Completing it approves the
  charges waiting (`validatePay`) → cost → invoice → Costs. A flagged job with charges waiting, or a job with no price,
  refuses it — never approved in bulk. Decided one by one elsewhere → it closes itself ("not validated twice").
- First idea (auto-approve when a task is ✓ Done) dropped by the owner's refinement: approval is the team's explicit step.
- The estimate follows the charges unless the team typed one (no column: "still equals what the charges said").
- Audit: `WorkProof` in the to-do panel, photos in Handymen rows; `/api/comment-image` serves the handyman's photos/receipts.

**Tested** on Neon branch `test-pay-check` with production data: backfill made 5 pay checks (#106 4 jobs $190, #125, #126,
#42, #94); a flag on #108 refused; validation approved 5 charges ($190) → 4 Costs rows; nothing left → closed by itself;
approving #125's charge elsewhere closed its check; #107 done with no price refused, then followed Tim's $75 charge; a
typed estimate stayed; two racing syncs left one open check; `/api/todos` done refused/approved through the real API.

**Round 2 (owner, same day): audit from Costs, minimal.** "In Costs, click any line to audit it — a repair or a purchase opens
its details, the same task that came from the to-do; hover '?' when something needs explaining, small buttons, minimalism —
to everything we just did." Costs' one-off lines open their origin (`auditExpense`); a repair opens the to-do's own side panel
(`TodoList task`, `/api/todos?task=`), no extra layer. The handyman's charge decisions became two small buttons (Approve /
Deny… — the note only when denying), the flag a small "⚑ Flag" with its meaning on hover; repeated status/notes trimmed.
Checked on the test branch with screenshots: a repair line → the "Fix Dishwasher" card with Tim's work; a clean line → house,
checkout, cleaner, price, guest; purchase, store order, extra and typed lines answer through the API.

**Round 3 (owner, same day, after the deploy): no sub-task — Approvals, and closing asks.** "Moving it to approvals like the
cleaners' was a very good idea — then the task is unnecessary: closing a repair without all approvals validated should offer a
pop-up to approve them all, or cancel; and approving the charge inside the repair work, where the evidence and photos are."
Then: "approvals in a section apart — purchases and expenses from outside — and the same structure everywhere (Costs, repair
work, Approvals): images, details; in Approvals and Costs a pop-up with the repair work." Done: Operations → Approvals (moved
out of Cleaners), each line = amount, what, who/house, receipts, Approve/Deny…, Open the repair ›; `PhotoStrip` shared by
Costs' audit, the repair and Approvals; `/api/todos` 409 `charges_pending` → "Approve all ($X) and close" / Cancel. 104 had
already been applied with its backfill (5 "Validate pay" sub-tasks, #132–#136): 105 soft-deletes them with a timeline line and
drops the column, run after the push. Tested on a Neon branch (deleted): closing #106 asked for 5 charges ($190); with #108
flagged, 3 ($130) and #108's 2 stayed pending; approve-and-close approved them and wrote 3 Costs rows; a to-do with no charges
closed as before; 105 removed the 5 sub-tasks and the list read without them. SOP #4 v5 (`.sop-105.mjs`).

**Round 4 (owner, same day):** "I don't see Approvals — leave it in To-do, that's fine" and Home's $ Approvals read 0. The
view of its own was missing from the side menu; Approvals is now a tab of To-do (and Home's card shows the same component,
deciding in place). Home's 0: it waited on the full crew-admin answer (Hostaway schedule); both now use the fast one.

## §173 — Guest portal guides: check-in steps and stay info from the Repository (2026-11-09)

Owner: the guest portal must give the way in and the house info from the Repository, which is "the base of everything".
What was decided, in order:
- **Data**: `checkin_guides` per unit (107: steps; 108: `house`; 109: `title`, `uses`). Steps = title, text, ≤ 3 photos
  (Drive, the record's "Check-in photos" folder, served by `/api/checkin-photo` only if a step names them), a video link
  (new tab) and a map pin (Google Maps / Apple Maps from the same point). Stay = ordered blocks: record parts (`field`)
  or the house's own text (Trash…). Codes never in git — a step says `{lockbox}` and the record fills it.
- **Shared guides** (owner: "a general repository — the 1xxx units are the oldest and had less info"): one per building
  (`shared:<slug>`), a unit `uses` it and adds extra steps; `{unit}` `{floor}` `{lockbox}` `{address}` `{checkin}` per unit.
  The Links loaded from the slides in Drive (Building 1: 7 steps, Building 4: 6 steps).
- **Guest page**: tabs Stay · Check-in · Extras (owner: "check-in is super important, apart"); Stay shows Wi-Fi, trash,
  rules, contact inline; photos open full screen (owner: guests could not open them). Palette = the public site's.
- **Builder UX** (owner: "think like a pro UX designer", then "simpler is better — a small cell next to the name"):
  no separate tool; ◆ Guide on the unit's row opens it. Pills from the record (drag or tap), steps as cards, Stay
  blocks in order, live phone preview "as" any unit. SOP #41 (draft).
- **Record fixes from the slides** (owner): The Links floor = 2nd digit, all units Access Fob, the guides' lockbox codes
  win; house_manual links filled from Drive. Slides to correct were listed to the owner (captions "4308", floors, the
  handwritten map with team notes).

## §174 — Who cleans by zone: Veronica the houses, Wilson the apartments (2026-11-15)

Owner: only two cleaners now (Veronica, Wilson). Veronica mainly the houses, Wilson the apartments; if Veronica has more
than three houses the same day, one goes to Wilson; every apartment to Wilson.
- A fourth rule, `assign_rule = 'zones'` (113 widens the check). It reuses `cleaners.zones` and `zoneOf` (Houses / CL / P2)
  instead of a new column: under this rule the ticked zones are the cleaner's **main** ones, not the only ones — the
  overflow (main cleaners at their max, or a zone nobody holds) goes to whoever else is free, fewest cleans that day first.
  The limit is the existing max cleans a day (Veronica 3).
- Before the switch (stars) the board already matched it through hand overrides and held picks; the simulation on
  production changed 3 cleans past the held window (CL1339 and P2-1304 → Wilson, Quest → Veronica).
- Kept as they are: hand overrides, held picks within `crew_auto_days` (already on a cleaner's page), carried cleans.

## §175 — Cleaners are told in their channel when their schedule changes (2026-11-15)

Owner, after the switch to zones (§174): a cleaner must hear about a change without opening their page (Veronica had a
house tomorrow). That evening tomorrow's reminder was sent again by hand to both channels. Built: `crewChannels.changes`,
checked every 15 minutes in the day against `crew_notified` (114) — the page's "Changes since" comparison, but measured
from what this cleaner was last told, not from the daily snapshot. Nights wait for 7 AM. Reassigned reads "cancelled" to the
one who lost it (§134 rule).


## §176 — The books get the channel's cut and the guest portal's Stripe sales (2026-11-17)

Owner: "integrate the Stripe payments into accounting… shield it: bring Airbnb's costs from Hostaway". Measured on 250
confirmed stays Jul–Oct 2026: Airbnb's `totalPrice` ($250k) carried $9.6k of occupancy tax Airbnb remits and $38k Airbnb
kept (`airbnbListingHostFee`, and on 24 stays a further withholding — `airbnbExpectedPayoutAmount` is what reaches the bank);
Vrbo/Booking.com/partners report `channelCommissionAmount` ($4.7k) and `taxAmount` ($1k). Revenue counted all of it.

- **Taxes leave revenue** (`reservationContribution` subtracts `taxes`): never Kaizen's money, and they inflated ADR.
- **The channel's cut leaves revenue too** — `channelCut` (finance.ts) per stay; first built as a "Channel fees" cost, then
  (owner, same day: "I don't handle the taxes — leave it as net income") subtracted in `reservationContribution`: revenue is
  net, what reaches the bank. Read live with the stay, never stored. Expedia's cut is not in Hostaway.
- Effect: October −$15.0k profit ($3.5k taxes, $11.5k fees); Jul–Oct −$50.2k.
- **Guest portal → books:** `guest_payments` (119), one row per Checkout Session, written by `recordSession` when the page
  confirms the session and by Stripe's webhook (`/api/report-link?stripe-event`, signed with `stripe_webhook_secret_enc`):
  checkout completed · charge captured (a deposit hold: what is kept beyond the charges is "Security deposit kept") ·
  charge refunded. Lines travel in the session's metadata (`item:amount`, held `~`). Income = kept lines of **live**
  payments (`portalIncome`, kind `portal`, dated the day paid); Stripe's fee = "Payment fees" cost. Test mode is listed in
  Revenue → Portal sales and never counted.
- **Extras are paid on the spot** (owner: "it makes no sense to leave it blocked waiting — process it only when they pay"):
  the 8 PM cut-off and "Needs our OK" are gone (`requestMode` deleted); early check-in / late check-out on a same-day
  turnover is not offered at all; every extra in the Extras section pays through the same embedded Stripe Checkout.

## §177 — Inventory reorganised: Places · To buy · History; a count can be filled from a written list (2026-11-17)

Owner: "fix the inventory so it can be used, reorganise it — act as an expert in UX and project management; counts in
person, and .md documents that load on their own". Found on real data: of 22 storage places, **all but one had never been
counted** — the record had nothing to compare against, so "to order" stayed blank and the page read as noise. The page was one
long column: a select to pick the place, a 7-column table with − [n] + on every row, then the cart and the moves under it.

- Three tabs (remembered per viewer): **Places** — a card per place with what it needs first (▲ reported not there; Never
  counted — muted, it is the common state, not an alarm; or "Counted <day>"), how many to order / refill, Open ›; **To buy** —
  the cart (unchanged); **History** — the moves (unchanged).
- A place: 📱 Count is the first button (with Refill / Draft order beside it); the table is Item · Here · Counted · To order. The
  planning columns (per clean, cleans ahead, keep at least) are behind **Details**; the record's − [n] + and ⇄ move behind
  **± Correct** (with Save corrections + why, as before); ✎ Edit settings unchanged.
- **Fill from a list (.md)** inside the Count sheet: a file or pasted text → `parseCountText` (bullets, "x", tables, "Name: n
  unit") → `matchCounts` (same words = sure; ≥ ⅔ shared words with no tie = close, listed; else not matched, listed) against
  this place's list, then the rest of the list → the sheet's counts; the person checks and saves as any count. "Download the
  template" = the place's items, "- Name (measure): ". No AI, no server change (`src/lib/inventory-md.ts`).

## §178 — Upsells are charged from their case: Stripe pay link + Hostaway hold; Airbnb through its Resolution Center (2026-11-19)

Owner: an upsell opened in the CRM (Inbox) or in To-do should be carried out from there, connected to Stripe — except Airbnb, where the team
gets the link to the Resolution Center or to change the dates. Elsewhere: block the dates, make the pay link, show it on the guest's portal
as a pending payment.

Decisions:
- **Hold first, then the link.** A guest must never pay for nights someone else can still book, so the pay link exists only once Hostaway
  reads back the block (nights) or the new hour. All-or-nothing on nights.
- **Blocking, not extending.** Only proven, read-back writes are used (`setNightOpen`, `updateReservationTimes` via `pushStayTimes`). Changing
  the reservation's own dates through the API is untried and channel-managed bookings may refuse it; the block keeps the nights meanwhile.
- **Airbnb is not touched.** Airbnb collects; an alteration needs the nights open, so nothing is blocked. An alteration's price is on the
  reservation (§162: not upselling); Resolution Center money is.
- **Live mode allowed** (unlike the portal's own checkout): the amount is set by a signed-in team member on the server, never by the page.
  Test-mode payments settle the charge but are never income.
- **Counted once.** The case's received is the income (§167); its `guest_payments` row carries `claim_id` and is left out of Portal sales;
  Stripe's fee still counts as a cost. Settling is guarded by `status = 'pending'`, so the page return and the webhook move it once.
- Pay link = Kaizen's own page in front of Stripe Checkout (sessions expire in 24 h; the link does not), on the portal's domain.

Round 2 (owner, same day, after an audit of the use cases): the guest pays by card or — on Airbnb — through the Resolution Center; Airbnb date
changes as alterations stay on Airbnb, the hour is set from Kaizen everywhere. **Nothing moves in Hostaway before the money** (the hold-first
rule above is replaced): once paid, an hour is written; extra nights extend a direct booking's own dates (so the lock, the clean and the
messages follow), and on a channel booking — the reservation cannot move — the nights are blocked and an urgent to-do asks for the door code,
the clean and the messages. Refusals become urgent to-dos, refunds come off the case, a sweep on the clock stands in for Stripe's webhook, and
Portal sales shows upsell-link payments apart so it agrees with Profit. Accepted as is (owner): no turnover check on early/late (no last-minute
requests), Vrbo / Booking.com / Expedia paid by card, the generic Resolution Center link.


## §179 — Finance → Analytics: a week at a glance, and the cleans back in Costs (2026-11-23)

Owner: "the week's costs and how they split; click cleaning → how many cleans, which cleaner cost most; the other kinds
too; occupancy by day with the day's detail; net income; the reviews of the week. Weekly for now — monthly later with
rent and utilities." Then: "the default week Sunday to Saturday, but any dates; an executive summary; minimalist."

- **Screen** `src/screens/Analytics.tsx` (+ its own `analytics.css`, so index.css stays the other sessions'), door
  Finance, Data & Tech → Analytics, permission `analytics` (its own: money and guests' words together). Range = last
  full week Sun–Sat by default (`weekOf`), presets This week / Last 30 days, ‹ › steps by the range's length, two dates
  (max 92 days). Everything is set against the same number of days just before.
- **Executive summary**: Net income · Spent · Occupancy · Reviews, each with ↑/↓ vs before (arrow + word, no colour), and
  four sentences built only from the figures (biggest kind of spend and who cleaned most; fullest night; net income;
  reviews and how many to read). The limit stays visible: one-off spend only, rent and utilities not in.
- **Four cards**, each opening across the width: Spent (share bar in ink steps, kinds as chips; Cleaning → cleans, deep,
  average, by cleaner; every kind → by unit + lines), Occupancy (a column per night; a night → who was in, arrivals,
  empty units; base = listings active and not parked, a blocked night counts as empty), Net income (finance.ts
  `reservationContribution`, the same rule as Revenue, + claims/upsells/portal), Reviews (stars, categories weakest
  first, "to read" = under 5 ★ or a category under 4 ★, private feedback shown, response rate = checkouts in the range
  that already wrote).
- **API** `GET /api/analytics?from=&to=` returns the rows of the range and the one before; `src/lib/analytics.ts`
  computes (tested). Spend = `expenses` one-offs (+ Stripe fees from portal sales, like /api/portfolio); the cleaner of a
  cleaning line comes from its note. The cleans themselves are read from `cleanings`, so "who cleaned" answers even when
  Costs is behind.
- **Reviews from Hostaway `/v1/reviews`** (`fetchGuestReviews`): per stay, guest-to-host, filtered by
  `submittedAtStart/End` or `departureDateStart/End`; rating /10 (Airbnb ×2), categories, public + private text. §40 still
  holds for the listing's aggregate rating (scraper only); a review tied to its reservation is not affected by recycled ids.
- **Bug found and fixed:** §137's nightly `syncCleaningCosts` lived only in `/api/cron`, which nothing calls (behind Access).
  No clean reached Costs from 2026-10-24 to 11-23 except when an extra was approved — profit was overstated by the
  cleaners' pay of that month. Now the clock's hourly Host Notes pass runs it (slack-cron.ts), in its own catch.
- **Later (owner):** monthly view with rent and utilities prorated per unit; profit per unit (income − spend, occupancy)
  to see which units lose money; review reports over longer spans.

## §180 — One charge, paid once: matching every request with the money already in (2026-12-10)

Owner, after Tiffani McCain (P2-4212) paid her $150 pet fee by card and Kaizen still held an Airbnb Resolution Center request
for it: "it is odd that this is not checked … see what was cancelled in different colours from what was paid … improve the
process when the payment is made somewhere else or marked from another place". Cause: the duplicate-cancel ran only for a
captured extra; her payment was the check-in with the deposit, so the whole Stripe payment was a hold (`held`).

How payment desks do it (Stripe's statuses, an accounting ledger's matching): each request is an obligation, each receipt from
any channel is matched to the stay's obligations of the same kind; the match settles it and what does not match is an
exception queue a person clears. Here: hooks at the moment money lands (portal payment, card link paid, RC marked received)
cancel same-kind RC requests; a twice-a-day reconciliation catches what a hook missed; the screens show one colour + icon +
word per state and a red "Needs a look" list. Card links already paid and kinds paid twice are not auto-fixed: a person
checks (one may need a refund). Details: docs/modules/guests.md "One charge, paid once".

## §181 — The deposit apart from the extras; lapsed holds seen (2026-12-24)
Owner: "Kaizen is returning everything when there is a deposit and upselling." Checked in Stripe: since 11-23 a check-in bill with the deposit was
one manual-capture PaymentIntent with the extras inside; the team never captured within 7 days, so Stripe cancelled 35 of them (`automatic`),
returning the deposit and $420 of extras, while Kaizen still said "held". Owner: holds should last by the check-out, not 7 days — a card hold
cannot (extended authorisation needs IC+ pricing; `disabled` on every charge), so: Stripe keeps the card (Kaizen only the ids, PCI stays with
Stripe), the extras are charged at once, and the deposit is held off-session when it protects the check-out — one hold a stay, no renewals
(chosen over renewing every 6 days: the guest would see two holds for a moment). Released 2 days after check-out unless a damage case is open.
Lapses are logged on the stay and their extras go back to Pending; for the three lost, the owner: "we send a message" (Remind…, a person sends). Same day, the owner: save the card on every check-in, waiver included (the waiver is for accidental damage; bigger or intentional
damage may still be charged); show only "Secure payment", the rest (Stripe keeps the card under its privacy policy, we keep no payment
details) behind the "?"; no Slack for now.

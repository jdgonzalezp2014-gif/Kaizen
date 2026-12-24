# Kaizen OS

Short-term-rental operations platform for Kaizen Guest Properties (~27 Hostaway listings,
Frisco/Austin/Celina TX; 22 active). The client owns it. Production:
https://kaizen-01v.pages.dev — repo `jdgonzalezp2014-gif/Kaizen`, branch `master`, **push = deploy**.

## Work one module at a time

Read only the module you are working on. Each says which files, tables, rules and open
items belong to it, and which `§N` of `docs/history.md` explain it.

| Module | Covers | Read |
|---|---|---|
| finance | Units, Revenue, Costs, pricing, Gemini, ratings feed, alerts | `docs/modules/finance.md` |
| operations | the board, cleanings, inspections, inventory, manual cleans, Host Notes, rates & rules | `docs/modules/operations.md` |
| work | tasks, repairs, claims, Hostaway tasks mirror, repair costs, done log | `docs/modules/work.md` |
| guests | agreement / ID status, Drive copies, Home check-ins, guest portal & upselling, check-in guides (◆ Guide in Repository) | `docs/modules/guests.md` |
| slack | the bot, @Kaizen, daily messages, the clock | `docs/modules/slack.md` |
| repository | native data repository, Drive files, Monday import | `docs/modules/repository.md` |
| platform | auth, roles, Settings, Home, SOPs, design, Hostaway client, shared libs | `docs/modules/platform.md` |
| website | public site (separate Lovable repo `kaizen-website`), hidden `/reservations` | `docs/modules/website.md` |
| inbox | Guest Services → Inbox (the CRM): guest conversations by channel, SMS, the outbox, automations, live events + the unanswered watch, the guest AI | `docs/modules/inbox.md` |
| sales | Sales & Growth → Pipeline: owner leads (Grok CSV import), call list, board, cadence | `docs/modules/sales.md` |

**Target structure (restructure, 2026-11-13/15)** — Core (listings + Repository, reservations, users/roles, Hostaway,
company tools) and area modules: Leadership · Guest Services (upsells, claims, **messages inbox + our AI, humans take
escalations**) · Operations · Guest Experience (listing health, check-in guides, verification) · Finance/Data/Tech ·
Shared tools · Vendor portal (cleaners + handymen) · Guest portal (online check-in, Stripe). Future: Sales & Growth, Schedules.
UI everywhere follows the handyman page (cards, carousel, "?" hints instead of text). New work lands under these names.
**The menu is this map since 2026-11-16** (`src/lib/modules.ts`: the rail and the phone's More are the modules; the old screens are
unchanged doors inside them; Guest Experience and Schedules are empty pages for whoever can open Settings; Sales & Growth → Pipeline is built, 2026-12-19).
The guest portal moves to its own domain: links to it are built only from `accounts.guest_portal_url` (`portalLink`).
**It will be sold to other hosts:** `docs/product.md` tracks what is reusable vs hard-wired to Kaizen — add a line there
whenever a session adds or hard-codes something tenant-specific. Outside services are set in Settings → Integrations, never in env.
**What comes next is `docs/roadmap.md`** (the owner's brief of 2026-11-16, in phases — one per session).

`docs/history.md` is the full decision log (177 KB). **Never read it whole** — open only the
section a `§N` points to (`grep -n "^## 64\." docs/history.md`; from 108 on `## §108`).
When a session changes a module, update that module's doc (and its open items) before
finishing. A new decision worth the long form gets a `## §N` section in history.md.

## Stack and runtime rules

- Vite + React on Cloudflare Pages; API = Pages Functions (`functions/api/x.ts` is `/api/x`).
  Neon Postgres (project `frosty-math-62141251`, branch `production`) via
  `@neondatabase/serverless` (HTTP; Workers have no TCP). Cloudflare Access (Google sign-in)
  in front of everything; identity = `Cf-Access-Authenticated-User-Email`. No auth code.
- Functions get bindings as arguments (`DATABASE_URL`, `ENCRYPTION_KEY`) — no `process.env`.
- `src/lib/` is pure (no fetch, no framework) and tested; `functions/_lib/` is server-only.
- Secrets: only in functions, encrypted (AES-GCM, `functions/_lib/crypto.ts`), shown masked,
  never written back masked.
- Multi-tenant by shape (`account_id`, composite keys); one account (id 1) in fact.
- Times: New York for the board, ops and timelines; Central (`teamTz`) for Slack's clock.

## Workflow

```
npm test                 # node --test (~266)
npx tsc --noEmit
npm run build
npm run migrate          # db/migrations/NNN_*.sql, recorded in _migrations — BEFORE pushing
                         # (reads DATABASE_URL_UNPOOLED first: to migrate a Neon branch, override BOTH)
git push origin master   # deploys
```
- Migrations applied: 001–105, 107–135 (136–137 written 2026-12-24, apply before pushing deposit-holds) (106 waits, §172 — its file is not in db/migrations while Wise is reverted; two 087s: 087_drop_claim_repair_cost, 087_reports). New ones are the next number.
- Testing on a Neon branch: `node --env-file=<branch file> scripts/migrate.mjs` (never `source` a URL with `&`);
  first set the branch's `accounts.hostaway_tasks = 'off'`, `slack_bot_token_enc = NULL` and `google_refresh_token_enc = NULL,
  google_access_token_enc = NULL` — a branch copies the credentials (§150; Drive: a branch made duplicate "Kaizen — …" folders, 2026-10-14).
- Local server (`$S` = scratch dir):
  `U=$(grep -h '^DATABASE_URL=' .env.local|head -1|cut -d= -f2-|tr -d '"'"'"); EK=$(grep -h '^ENCRYPTION_KEY=' .env.local .dev.vars|head -1|cut -d= -f2-|tr -d '"'"'"); nohup npx wrangler pages dev dist --port 8799 --binding "DATABASE_URL=$U" --binding "ENCRYPTION_KEY=$EK" --binding "ALLOW_UNAUTHENTICATED=true" > $S/wrangler.log 2>&1 &`
  Stop it with `ps -eo pid,args | grep "[w]rangler pages dev"` + kill (`pkill -f` kills its own shell).
- Screenshots: `node scripts/screenshot.mjs <Tab> <out> [width] [SubTab] [click]`;
  `PROBE='<js>'`, `VIEWPORT=1` for fixed elements, width `390` for a phone.
- One-off scripts live in the project dir (`./.x.mjs`, deleted after):
  `node --env-file=.env.local --experimental-strip-types .x.mjs`.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Standing rules (from the owner)

- **Slack messages are minimal (2026-11-23):** every message Kaizen posts (channels and DMs) shows only the minimum on top —
  a one-colour mark, what it is, the unit, one short detail — and one small ↗ button into Kaizen. The details go in the
  message's thread (first reply). No colour emoji (🛒 is the one exception), no rows of buttons: the work is done in Kaizen.
  Unless a detail is truly needed on top. See `docs/modules/slack.md`.
- **Ask before changing the daily file sheet or its Apps Script** (`../cliente-gas`) — the team edits it daily.
- **Never run destructive Neon tools** without asking.
- Never repeat or write back secrets; the Hostaway key is never shown.
- **All UI text in English** (the owner writes in Spanish; answer him in Spanish). Exception: the
  cleaners' crew page is English or Spanish per cleaner (§129, `src/lib/crew-i18n.ts`).
- Outward actions (posting to the team's Slack, writing to Hostaway) need confirmation.
  Slack tests → #kaizen-task or ephemeral to Juan; the team is in #kaizen-ops.
- The Hostaway task mirror is ON: a test task is also created in Hostaway — avoid, or clean both.
- Conventions: comments say *why*; verify on real data ("deployed" ≠ "works"); colour never
  carries meaning alone (icon + word); state limitations in the UI; delete what nothing reads;
  agents draft, humans send.
- **Instructions go behind a "?"** (`<Hint>`, `src/components/Hint.tsx`) beside the section's title — never as paragraphs
  of how-to on screen (visual noise). Every new screen, card or form gets its "?" with how it works. What a state, a limit
  or a warning says stays visible.
- **SOP format (§151):** purpose/trigger/owner/steps/doneWhen are the DB fields; `body` gets
  "## Rules" (if → then, only if there are any) and "## What the system does" (only if
  something happens on its own) as its last headers, in that order, when they apply — so an
  assistant answering from SOPs can always find them by name. A screen or flow that changes
  updates its SOP in the same session (a new `sop_versions` row); no SOP yet → write a draft
  in this format. A new screen is added to `FEATURES` in `src/lib/sops.ts`.

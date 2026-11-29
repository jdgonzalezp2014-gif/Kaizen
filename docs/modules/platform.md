# Module: platform

What every module stands on: auth and roles, Settings, Home, SOPs, design system, the
Hostaway client, sync, crypto, migrations.

## Files

- App shell: `src/App.tsx` (tabs from the server, `?sop=` deep link, SOP panel state),
  `src/api.ts`, `index.html` (theme before first paint), CSS.
- Screens: `Home.tsx`, `Settings.tsx` (credentials, members & roles grid, allow-list, Drive,
  Slack panel, ingest token, daily file links), `Sops.tsx`; components `Sops.tsx` (panel,
  floating button, step by step), `ThemeToggle.tsx`, `Modal.tsx`, `Loading.tsx`.
- API: `_middleware.ts` (allow-list + role gate; SELF_AUTHENTICATING = `/api/observations`,
  `/api/slack`, `/api/slack-cron`, `/api/crew-link`, `/api/report-link`), `settings.ts`, `roles.ts`, `sops.ts`, `sync-units.ts`.
- Server libs: `auth.ts` (identify), `roles.ts` (permissions → routes/tabs, `mayAccess`),
  `accounts.ts` (credentials, accessOf), `crypto.ts`, `db.ts`, `hostaway.ts` (client: token
  kept, paging, calendar writes verified by read-back), `sync.ts`.
- Pure libs: `sops.ts` (FEATURES, markdown-ish parser), `dates.ts`, `format.ts`.
- Scripts: `migrate.mjs`, `seed-sops.mjs` (idempotent by title), `screenshot.mjs`,
  `set-credentials.mjs`, `sync-units.mjs`. `screenshot.mjs` takes `PAGE='/report#w=…'` with tab `-` for a field link.

## Tables

`accounts` (credentials encrypted, allowed_emails, ops/slack/drive config), `members`,
`roles`, `member_audit`, `sops`, `sop_versions`, `sop_sections` (parent_key), `_migrations`.

## Rules that bite

- **Calendar log (§169, 2026-10-27):** Operations › Calendar log (`src/components/CalendarLog.tsx`, GET `/api/calendar-log`,
  permission `operations`) — when nights were blocked, opened or booked, Hostaway's own changes included. Hostaway keeps no
  history (a day = status + note), so `functions/_lib/calendar-watch.ts` looks hourly (`/api/slack-cron?job=calendar`, a second
  step in `slack-cron.yml` — its own 50-subrequest budget) a year ahead and keeps one code string per listing (`calendar_watch`);
  changed nights go to `calendar_changes` (`was`/`became`, `since` = the look before). Known to the hour, never who. The first
  look is the baseline; a calendar that came back partial is skipped, never diffed. Pure: `src/lib/calendar-watch.ts`.
- **Links follow the screen (2026-10-26, `src/components/useUrlState.ts`):** the query says the tab and its
  sections — `?tab=` (App `go`/`goOps`, whole query replaced on a new tab), Operations `view` + Setup `section`,
  To-do `list` (+ `todo`/`claim`), Costs/Revenue `view`, SOPs `section` (+ `sop`), Repository `table`
  (+ `repo=<table>/<id>`), cleaner/handyman pages `sec`. Sections push a history step (back/forward work);
  an open record only replaces (copyable, back leaves the section). Defaults are left out of the address.
  Old links (`?tab=` `?sop=` `?todo=` `?claim=` `?repo=` `#crew/` `?drive=` `?report=`) still land, now
  rewritten to the canonical form instead of stripped. Path and hash are never touched. Filters, search,
  pop-ups and Home's card are not in the address on purpose.
- Two gates: Access decides who reaches the app; `allowed_emails` decides who is ours.
  Exception (§122): an address on the cleaners roster gets role `cleaner` (only its own crew page),
  checked in accessOf BEFORE "no member row = admin", and skips the allow-list.
  Same for handymen (§137): an active vendor's email → role `vendor` (permission VENDOR: `/api/vendor`,
  `/api/settings` GET; tab `vendor` = their work orders, no header), checked after cleaners.
  SELF_AUTHENTICATING also lists `/api/crew-link` and `/api/report-link` (secret-link doors: the token is
  the only credential, they never trust identity headers). Cloudflare Access has a **Bypass app "Kaizen —
  public links"** (Bypass Everyone, live 2026-10-12) for `/report`, `/api/report-link`, `/crew`,
  `/api/crew-link`, `/assets/*` — verified: those answer without sign-in, `/` and every other `/api/*`
  still redirect. A new public page needs its path added there (§134). `/api/report-link?stripe=<signed>` is a payee's
  Stripe setup link (§168) — same door, no new bypass.
  Empty list = any authenticated caller; DB failure = 503, never a pass (§29).
- **Identity only on hosts Access guards (2026-11-16, `accessHost` in auth.ts).** A custom domain of this Pages project whose DNS
  is outside Cloudflare (the guest portal's `stay.kaizenguestproperties.com`) has **no Access in front** — the identity header there
  is whatever the caller types. `identify()` reads it only on `*.pages.dev`, localhost and the hosts in the `ACCESS_HOSTS` variable;
  on any other hostname every signed-in route answers 403 and only the self-authenticating ones (signed link / token) work.
  A team app on a custom domain: put it behind Access first, then list it in `ACCESS_HOSTS`. Still open: validate the Access JWT
  (`Cf-Access-Jwt-Assertion`, team certs + AUD) instead of trusting the header — defence in depth.
- Sign out (2026-10-26): a link to `/cdn-cgi/access/logout` (Access ends the session) in the phone's More list
  and the side rail's foot. The crew/vendor-only pages have no header and no sign-out yet.
- **Payouts (§168):** permission `payouts` (`/api/payouts`) — paying invoices is not part of Operations' edits. Settings → Payments
  holds the Stripe secret key (`accounts.stripe_secret_key_enc`; test keys only, checked against Stripe's /balance before saving).
- Roles are named sets of permissions (Settings grid, each tick saves at once); allow-list
  of routes — a new route is closed until listed; no member row = admin; unreadable role =
  nothing; a list with no admin or that demotes the saver is refused (§49, §65, §75).
- Nothing renders before the role is known; a failed load says so (§52, §55).
- Hostaway client: listings `specialStatus`; discounts are multipliers (0 = unset);
  calendar write undocumented → try PUT/POST/array, success only by reading back (§14, §31).
- SOPs: sections + one level of subsections; per-screen floating "📘 SOPs for this screen";
  docked panel that persists across tabs and minimizes; step-by-step mode; every content
  change = a new `sop_versions` row with a note; review cadence (§92, §96–§98).
  SOPs edited outside the API must also insert `sop_versions`.
  **Fixed format for an AI assistant (§151):** no schema change — `body`'s last headers, in
  order, when they apply: "## Rules" (if → then) and "## What the system does" (automatic
  behaviour). Everything else already has its own field (purpose/trigger/owner/steps/doneWhen).
  A screen with no real SOP yet, or a fictitious one (no matching screen/feature), hurts an
  assistant more than a gap does — don't write one.
  The panel also shows "🧪 Practice · Practicar" links on the screens in `PRACTICE_FOR` (§139, operations module).
  Feature `crew.page` (§128) is the cleaner's own page: cleaners have no SOP access, so its published SOPs
  reach them through /api/crew (`help`), not the library.
- **Design system: `docs/design-system.md`** (redesign, §158) — tokens at the top of `src/index.css`; a screen's
  rule reads tokens (`--fs-*`, `--r-*`, `--s-*`, `--shadow*`, colours), never its own px/hex. Phone (≤720):
  bottom tab bar (`TabBar` in App.tsx, `TabIcon.tsx`), always 4 + More (More also holds "Report a bug / request", 2026-10-15); `--tabbar-h` lifts fixed things.
- Design: day theme by default via `data-theme` (never prefers-color-scheme); status shapes
  ● ▲ ■ ○; colour means one thing (red failure, amber attention, green confirmed, blue
  action); no modals over the thing being compared; Home folds, three items per card;
  phones: nothing scrolls sideways (§20, §27, §28, §80, §81, §91).
  2026-11-29: the phone header (brand, day, "Sound off", bell, moon) made every page 469px on a 390px phone — header gap 8px,
  "Sound off" is its icon alone there. Check with `scripts/screenshot.mjs <Tab> out.png 390` ("page width" must equal the viewport).

## Navigation by modules (owner, 2026-11-16)

- The menu is the company's areas (`src/lib/modules.ts`, pure + test): Leadership (Overview = Home) · Guest Services (Inbox, a door to
  Claims & upselling) · Operations (its views, minus the vendors) · Guest Experience *(Phase 2, empty)* · Finance, Data & Tech (Units,
  Revenue, Costs) · Sales & Growth *(Future, empty)* · Schedules *(Future, empty)* · Shared tools (SOPs) · Vendor portal (Cleaners,
  Handymen — still Operations' views) · Guest portal (preview ↗) · Core (Repository, Settings).
- **Screens, tabs, permissions and addresses are unchanged** (`?tab=operations&view=crew` still is what it was): a module is a group of
  doors. `navFor(tabs, permissions)` cuts the map to the person; `isActive` lights the module that owns the screen (an `alias` door, like
  Guest Services → Claims, never lights up). Desktop rail: one icon per module, its screens on hover (`SideNav`); the list scrolls
  when it is taller than the screen. Phone: `barLinks` = the first screen of the first four modules + More = the whole map by module.
- Planned modules (`phase`) draw `ModuleSoon` (name, phase, what will live there) at `?tab=experience|sales|schedules` — for whoever
  can open Settings; no permission, no route, no data. What gets built lands under that name.
- A new screen: a permission with a `tab` in roles.ts, a `Tab` in App.tsx, a link in `MODULES`, an icon in `TabIcon.tsx`.
- `src/api.ts` `call` (fixed 2026-11-16): a refusal that carries only `message` (claims-money, checkin-guide, inbox) used to surface
  as a bare "HTTP 400" and lose its reason; it now returns the body like the `error` ones.

## Open items

- SOP library cleaned up for an AI assistant (§151, 2026-10-13): deleted the TEST SOP, two
  test sections, and 6 drafts superseded by the current crew flow (pre-§150 model). Rewrote
  #10, #14, #15 to match current behaviour; rewrote #22/#23 (the crew step-by-step) to the
  real report menu (⚠️ wrong · 🧴 request · 🛒 bought). Wrote 8 new drafts for screens that had
  none: Calendar (#24), Notes log (#25), Rates & rules (#26), Costs (#27), Units/Revenue
  pricing (#28), vendor work orders (#29), Settings members (#30), Setup overview (#31).
  **Owner published all 24 the same day** (incl. the pre-existing #1–#6, #11–#13 backlog).
  Coverage now: 24/24 live SOPs published, every FEATURES screen covered except `vendor`
  (no such feature key — see §151) and `crew.page`/`crew.page.es` (covered by #12/13/22/23).
  **#1 Check-in readiness still carries its own "## To confirm before publishing" note** (the
  exact cut-off time for a missing signature) — published anyway at the owner's instruction;
  worth a look next time that module is open.
- Still to decide: whether @Kaizen in Slack should answer "how do I…" questions from
  **published** SOPs only (moot now that all are published, but the rule still matters the
  next time a draft is written) — the Slack module's call, flagged here because it's the
  reason this cleanup happened.
- Offered: Google login privacy page; Autohost background checks.

## History

§1–§3, §8, §10–§13, §20, §27–§29, §49, §51–§52, §55, §65, §67, §75, §80–§81, §91–§92, §96–§98, §137, §151, §158.
- **Home to-dos on a phone (owner, 2026-10-15):** the Tasks / Repairs / Claims pills take the card's header row alone (swipe); + / All ↗ / "?" sit at the right of the first bucket's line ("Now"), absolutely placed inside the tab body (`.todos-aside`); desktop unchanged (`Todos.tsx` `tabsInHead`, `usePhone`). Tried and dropped: tinted "islands" in the header row (the pills read as a toggle).
- **Home's "Units in red" cached (owner, 2026-10-13, migration 077 `api_cache`):** `/api/forward?cache=1` (Home only) keeps
  the answer 10 min for everyone (`forward:<asOf>:<days>`); *.pages.dev has no usable Cache API. The card says when it
  was read. Units asks without `cache` — live.
- **Explanations behind a "?" (owner, 2026-10-14: too much text on screen):** `src/components/Hint.tsx` — a ? beside a title;
  the text shows on hover, keyboard focus or a tap (role=tooltip, Escape closes). Since 2026-11-29 an open pop-up (Hint, Peek, IconFlag)
  slides left to fit inside the screen and any scrolling/clipping box around it (`useFit`) — it was cut off at the CRM stay panel's edge. Only explanations move there; states, limits,
  warnings and empty states stay on screen. Done (2026-10-14): Settings → Slack, Operations (16), Settings (17), Inventory (9), Crew's
  admin parts (2), Revenue, Cleanings (2), Costs. Kept on screen on purpose: Todos' notes and Units' data caveats (states),
  the cleaner-facing crew page, empty states.
  Hover (Hint/Peek): closes 250 ms after the pointer leaves, and an invisible bridge covers the gap to the pop-up —
  before, crossing the 6 px gap closed it (owner, 2026-10-15).
- **Navigation (§159, owner 2026-10-14):** tablet/desktop = a side rail (`SideNav`, App.tsx) that slides open on hover,
  Operations' views inside it (`goOps` → Operations `nav` {v, n}); no top bar ≥ 721 px. Phone = header + bottom bar.
  Home: no summary pills (they repeated the cards); centred 1120 px with equal-height cards on a big screen; no uploads or
  Hostaway links on a phone. `scripts/screenshot.mjs` clicks `.side-link` (big) or the bottom bar / More (phone).
- **Reports (owner, 2026-10-15):** "Report / request" at the rail's foot (above day/night) and in the phone's More — the
  bug / request form and what was sent (`src/components/Reports.tsx`, `/api/reports`, open to every member). Details: slack module.
- **Round 4 (§159):** the rail opens on hover or keyboard focus (`:has(:focus-visible)`) — not after a click (it stayed
  stuck open). The day is in the menu (`Today` in App.tsx: a calendar leaf in the rail, a chip in the phone header); Home has
  no heading. Home ≥ 1280 px: three columns (check-outs · check-ins · coming up / to-do ×2 · units in red, `data-card`).
  **Open: the owner says the time is Central (CST); the board, ops and timelines still compute "today" in New York (43
  places, the daily file's zone) — a separate, asked-for change.**
- **Home = To-dos + a strip of modules (owner, 2026-10-14, §159):** desktop — To-dos fills the left column (~2/3); the right
  column is a horizontal strip of chips with counts (Check-ins/outs, Coming up, Units in red — only what the role may see,
  `mods` in `Home.tsx`) and the chosen module's panel under it. Phone — the same strip is the top tab bar and also carries
  To-dos (default); one module on screen, To-dos stays mounted (hidden) so its count and state survive. A new widget = one more
  entry in `mods`. Cards no longer fold (`useFolded` removed). Check-ins and check-outs are one module. Labels stay in English.
- **Home, zero noise (owner, 2026-10-14):** no "Show X more" and no urgency summary line. The To-dos card header is title · count · "?" · + Add (`TodoList head`); urgency lives in the Now bucket and the ▲ on a pill. Feeds (`.home-todos .work-tab-body`, `.home-slide`) scroll inside a fixed height (`--feed-h`) with the scrollbar hidden. Phone: pills swipe on one row, 44 px targets.
- **Home strip + panel, one box (owner, 2026-10-15):** on the desktop screenshot the chip strip floated on the page
  background above a separate white panel, sitting lower than the To-dos card's top. ≥721 px, `.home-side-col` now
  carries the card look itself (white, border, radius, shadow, padding) so it is level with `.home-main-col`'s To-dos
  card; `.home-rail` sits inside it with a hairline under it, and the nested `.home-card` (the Panel) goes transparent/borderless
  so there's one box, not two. Phone is untouched (`.home-side-col { display: contents }` there, so none of this applies).
- **The menu's date, CST, foot of the rail (owner, 2026-10-15):** the boxed "OCT 15" at the top of the desktop rail
  (`App.tsx` `Today`) read as ugly and was in New York, not the team's zone. Moved to `.side-foot` (after `ThemeToggle`,
  right-aligned, plain footnote-size text reusing `.side-word`'s hover fade) and switched to `America/Chicago`
  (CST/CDT) — the same zone as `teamTz`'s default. This settles the menu part of the §159 "Open" item above; the
  board/ops/timelines' 43 places still compute "today" in New York — still a separate, asked-for change.
- **Home modules (owner, 2026-10-27, §170):** "Units in red" is now **Low performance** (same Units rule); new **Missing data**
  module (permission `repository`: units with a Critical/High gap, the rest counted in the foot; a unit opens its record via
  `onGo('repository:repo=<table>/<id>')`, "Open Missing data" via `repository:check=missing` — App's Home `onGo` passes
  `k=v` subs to `go`). Owner: Missing data and Low performance stay separate modules. The strip is ONE row, a carousel
  (owner: two rows lose the look): ≥ 721 px the hidden side fades and gets ‹ › (`home-rail-wrap`, measured each render);
  phone swipes as before. Missing data reads Hostaway's listings once per Home visit (no cache — a just-filled field must
  disappear); add an `api_cache` like `forward` if Hostaway ever rate-limits.

## The bell — guest messages + task alerts (2026-11-17)
Owner: "the notifications of messages and task alerts in the bell, with a professional customization and test menu".
- `src/components/LiveBell.tsx`: one list (last 40, localStorage `kaizen.notify.feed`) of guest messages (`useGuestFeed`
  from GuestPing — whoever can open the Inbox) and work updates (`useLive` — whoever sees the to-dos); All / Messages /
  Tasks chips when both. Click → the to-do or the conversation. Bell shown if either applies. A grey dot = paused.
- `src/components/NotifySettings.tsx` (the gear → modal, portaled to body): Status checklist (sound unlocked, volume,
  desktop permission + Turn on, pause, quiet hours) + Pause 30 min / 1 h / 4 h / until 8 AM; per kind: on, urgent only
  (messages: guest AI's `urgent`; tasks: priority high/urgent), tone (Chime/Ding/Soft/Pulse/Silent + Play), notice on
  screen, desktop notice, and two test buttons (normal / urgent) that go through the same path as a real one
  (`BELL_TEST` window event; marked "Test", open nothing; desktop shows even with the tab visible). One volume; quiet
  hours (local clock, across midnight) with "urgent still rings". Reset to defaults.
- Rules are pure in `src/lib/notify.ts` (`normalizePrefs` — also reads the §166 `kaizen.live.sound` once, `inQuiet`,
  `decide`): filters keep a notice out of the list; pause / quiet hours only silence it. Prefs: localStorage `kaizen.notify.prefs`.
- Tones: `src/components/chime.ts` (Web Audio, no files). Per browser only — no cross-device settings or "seen" (open item).

## Ask Kaizen — the help assistant (2026-11-17)

- Files: `src/lib/assistant.ts` (+ test, pure: `lookup`, `recName`), `functions/api/assistant.ts` (POST `{ question }`),
  `src/components/Assistant.tsx` (the round button above each screen's "?", and its panel). The SOPs' floating button is now a round "?".
- **Rules before any model (owner: scripts first, save tokens).** 1) Repository: a question that names a record (all of its name's
  telling words, or at least half) is answered from the record — 4 queries, no AI; fields = the ones asked for (wifi, password, code…,
  English or Spanish), else the first 8. Secrets are only `{ column }`: the panel reveals through `/api/repository-reveal`
  (permission `repository.reveal`, `repo_reveals` log) and hides the value after 30 s. 2) SOPs: `rankSops` by words; no match → no AI;
  a match → ai-chain chat tier with `helpPrompt` (the same as @Kaizen in Slack). Seen on real data: "wifi de Amber Valley" 1 s by rules;
  a process question ~3.5 s by flash-lite.
- Route `/api/assistant` POST is under both `sops` and `repository`; the handler checks each part itself. Nothing is stored.
- Not looked at in a browser yet (built and type-checked only). Hostaway `units` are not Repository records: "P2-1406 door code" finds
  nothing unless the listing has a record. Next (roadmap phase 4): the same brain behind @Kaizen, tools that act (record an invoice).
- **2026-11-19 (audit):** with nothing asked, a record shows the fields people open it for first (`FIRST`: address, lock, Wi-Fi,
  check-in/out, guests, beds, parking…), not the table's first columns (Name, Active, Subitems). `FIELD_WORDS` gained check-in/out, pets,
  guests, beds, rules, cancellation, fees, keys/fobs, trash, elevator (EN/ES). A question that names ONE record but no field it has, with
  2+ other words (`extraWords`: "does Napa Valley have a pool table?"), goes to the chat tier with that record's non-secret fields
  (`recordPrompt`, `recordText` — codes withheld by `scrubCodes`) and the sentence shows above the card (`found: false` = not recorded).
  A field asked by name stays rules-only. Not seen in a browser.
- **SOP sections follow the menu (migration 118, NOT applied):** one top section per module (`mod-*`), the old sections are their
  children (keys unchanged). Draft SOP: `.sop-118.mjs`.
- 2026-11-17: "Sound off" by the bell until the page is clicked once (browsers keep a page silent until then); its click turns sound on and plays the tone. `testChime` now waits for the audio context to open (the first click was silent).

## AI tasks — which AI answers each job, in order (2026-11-23)
Owner: "each task with a first AI, a second, a different one; turn them on/off, move them". **Settings → Integrations → AI** = the keys card
(Gemini, Claude, Jina; the old Gemini "Model" field is gone) + **AI tasks** (`src/components/AiTasksPanel.tsx`, `/api/ai-tasks`, permission `settings`).
Tasks (`src/lib/ai-tasks.ts`): Questions to Kaizen (@Kaizen, Ask Kaizen, SOP keywords) · Sorting guest messages (triage) · Reading Slack threads
(orders/carts, SOP drafts) · Receipts (no Workers AI — cannot see images) · Guest replies · Price suggestions & local events (Gemini only — web search).
Each = up to 4 steps {provider gemini|workers|claude, model, on}, tried top to bottom by `askJson(…, { task })` (ai-chain.ts); off / no key / cannot do it
= skipped (the card says why). Unsaved task = its default = the old fixed order, so nothing changed on deploy. Guest replies now fall back too (before:
one model, no chain). `accounts.ai_last` is now per task (shown on each card; triage does not log). Column `accounts.ai_tasks` = **migration 125,
NOT applied** — the code reads it through `to_jsonb(accounts)` so it runs before 125; saving needs 125. Not seen in a browser yet.


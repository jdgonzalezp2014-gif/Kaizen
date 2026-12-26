import { stayToken } from './lib/guest-portal.ts';
/** Thin typed client. Every call goes to a Pages Function; none touch a credential. */

export interface Account {
  id: number; name: string;
  hostawayAccountId: string | null;
  hasHostawayKey: boolean;
  hasGeminiKey: boolean;
  hasClaudeKey: boolean;
  hasStripeKey: boolean;
  stripePublishableKey?: string | null;
  hasStripeWebhook?: boolean;
  hasJinaKey: boolean;
  hasBnbcalcKey?: boolean;
  hasIngestToken: boolean;
  hasQuoKey: boolean; quoFrom: string | null;
  quoRecipients: string[]; quoLive: boolean;
  geminiModel: string;
  targetNetPerUnit: number; occFloorPct: number; stayNights: number;
  fwdStudyDays: number; offlineAfterDays: number;
  cleaningsCsvUrl: string | null; feedCsvUrl: string | null;
  cleaningsSheetUrl: string | null;
  dailyNotesCsvUrl: string | null; dailyInspectionsCsvUrl: string | null;
  dailySettingsCsvUrl: string | null;
  repoApiUrl: string | null; hasRepoKey: boolean; repoAppUrl: string | null;
  allowedEmails: string[];
}
export interface Connection { ok: boolean; message: string; units?: number }
export interface Member {
  email: string; role: string;
  /** Cannot be removed or demoted by anyone else. Shown, never hidden. */
  is_primary?: boolean;
  added_at?: string;
}
export interface MemberAudit {
  actor: string; action: string; email: string; detail: string | null; at: string;
}
export interface RoleDef { key: string; name: string; permissions: string[]; builtin: boolean; members?: number }
export interface PermissionDef { key: string; label: string }
export interface SettingsResponse {
  ok: boolean; user: string;
  role: string;
  /** What the role permits; '*' is admin. */
  permissions: string[];
  tabs: string[];
  roles?: RoleDef[];
  catalog?: PermissionDef[];
  /** Null for an ops member: they get their identity and their tabs. */
  account: Account | null;
  connection: Connection | null;
  members?: Member[];
  audit?: MemberAudit[];
}

export interface ImportProblem { row: number; problem: string }
export interface ImportResult {
  ok: boolean; dryRun: boolean; kind: string;
  total?: number; ready?: number; written?: number; skipped?: number;
  problems?: ImportProblem[]; preview?: unknown[]; error?: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) }
  });
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  // A failed call returns its reason rather than throwing a generic
  // Error, because every one of these has a message worth showing.
  // …whether the route names it `error` or only gives a `message` (claims-money, checkin-guide and the inbox do):
  // before 2026-11-16 a refusal with a message alone surfaced as a bare "HTTP 400" and its reason was lost.
  if (!res.ok && !(body as { error?: unknown }).error && !(body as { message?: unknown }).message) {
    throw new Error(`HTTP ${res.status}`);
  }
  return body as T;
}

export const getSettings = () => call<SettingsResponse>('/api/settings');

export const saveSettings = (body: Record<string, unknown>) =>
  call<{ ok: boolean; account?: Account; error?: string }>('/api/settings', {
    method: 'POST', body: JSON.stringify(body)
  });

export const importCsv = (kind: 'expenses' | 'claims', csv: string, opts: { commit?: boolean; dayFirst?: boolean } = {}) =>
  call<ImportResult>('/api/import', {
    method: 'POST', body: JSON.stringify({ kind, csv, ...opts })
  });

export const syncUnits = () =>
  call<{ ok: boolean; fetched?: number; active?: number; error?: string }>('/api/sync-units', { method: 'POST' });

/* ── forward window & pricing ─────────────────────────────────────── */

import type { ForwardUnit } from './lib/forward.ts';

export interface ForwardResponse {
  ok: boolean;
  meta: { asOf: string; days: number; to: string; tookMs: number; occFloorPct: number;
          offlineAfterDays: number; parkedThrough: string; generatedAt?: string };
  units: ForwardUnit[];
  error?: string;
}

export const getForward = (asOf: string, days: number, cached = false) =>
  call<ForwardResponse>(`/api/forward?asOf=${asOf}&days=${days}${cached ? '&cache=1' : ''}`);

export interface PriceChange {
  listingId: string;
  baseRate?: number | null;
  discountPct?: number | null;
  discountKind?: 'window' | 'weekly' | 'monthly';
  from?: string;
  to?: string;
  note?: string;
  confirmed?: boolean;
  recordOnly?: boolean;
}

export interface PriceResult {
  ok: boolean; id?: string; pushed?: string | false; detail?: string;
  message?: string; error?: string;
  occupancy?: number | null; nightsOpen?: number; nightsTotal?: number;
}

export const applyPrice = (body: PriceChange) =>
  call<PriceResult>('/api/pricing', { method: 'POST', body: JSON.stringify(body) });

/* ── expenses ─────────────────────────────────────────────────────── */

export interface FixedLine {
  id: string; label: string; unit_id: string | null; unit_name: string | null;
  shared: boolean; category: string; amount: string; notes: string | null;
}
export interface VariableExpense extends FixedLine {
  start_date: string; end_date: string | null; frequency: string; created_by: string;
  /** 'repair' = written by a completed repair (§95), external_ref = its task. */
  source?: string | null; external_ref?: string | null;
}

export const getFixed = (month: string) =>
  call<{ ok: boolean; month: string; lines: FixedLine[]; carryable: FixedLine[] }>(`/api/expenses?month=${month}`);

/** Finance → Analytics: the range's rows and the previous range's (functions/api/analytics.ts). */
export interface AnalyticsData {
  ok: boolean; range: { from: string; to: string; days: number }; previous: { from: string; to: string }; asOf: string;
  units: { id: string; name: string; live: boolean }[];
  stays: { listingId: string; reservationId: string; arrival: string; departure: string; guestName: string | null;
           totalPaid: number; cleaningFee: number; taxes: number; channelFee: number; channel: string }[];
  costs: { id: string; on: string; unitId: string | null; category: string; amount: number; label: string | null; source: string; cleaner: string | null }[];
  cleans: { key: string; on: string; unitId: string | null; unit: string; cleaner: string | null; price: number | null; deep: boolean }[];
  income: { unitId: string | null; on: string; amount: number; kind: 'claim' | 'upsell' | 'portal' }[];
  reviews: { id: string; listingId: string; reservationId: string; channelId: number; status: string; rating: number | null; submittedAt: string;
             departure: string; guest: string | null; publicReview: string | null; privateFeedback: string | null; categories: { category: string; rating: number }[] }[];
  departures: { listingId: string; status: string }[];
  /** Field charges still waiting for approval — not in Costs, never in Spent's total. */
  pending: { id: string; on: string; who: string; kind: string; unitId: string | null; category: string; amount: number; description: string; todoId: string | null }[];
  reviewError: string | null;
}
export const getAnalytics = (from?: string, to?: string) =>
  call<AnalyticsData>(`/api/analytics${from ? `?from=${from}&to=${to ?? ''}` : ''}`);

export const getVariable = (from?: string, to?: string) =>
  call<{ ok: boolean; expenses: VariableExpense[]; capped?: boolean }>(`/api/expenses${from || to ? `?from=${from ?? ''}&to=${to ?? ''}` : ''}`);

export const postExpense = (body: Record<string, unknown>) =>
  call<{ ok: boolean; id?: string; added?: number; message?: string; error?: string }>('/api/expenses', {
    method: 'POST', body: JSON.stringify(body)
  });

export const deleteExpense = (id: string) =>
  call<{ ok: boolean; deleted: number }>(`/api/expenses?id=${id}`, { method: 'DELETE' });

export interface UnitRow {
  id: string; name: string;
  /** Listed in Hostaway AND taking bookings. */
  active: boolean;
  /** Hostaway's own flag, before the parked test. */
  listed: boolean;
  parked: boolean;
  cleaning_fee: string | null;
  cleaning_fee_source: string | null;
}
export const getUnits = () => call<{ ok: boolean; units: UnitRow[] }>('/api/units');
export const setCleaningCost = (id: string, cleaningFee: number | null) =>
  call<{ ok: boolean }>('/api/units', { method: 'POST', body: JSON.stringify({ id, cleaningFee }) });

export interface CleaningMatch { id: string; name: string; amount: number }
export const pullCleanings = (url: string, commit = false) =>
  call<{ ok: boolean; dryRun?: boolean; updated?: number; matched?: CleaningMatch[];
         unmatched?: string[]; message?: string; error?: string }>('/api/cleanings', {
    method: 'POST', body: JSON.stringify({ url, commit })
  });

export interface Suggestion {
  action: 'hold' | 'lower_rate' | 'raise_rate' | 'lower_minimum_stay' | 'adjust_discounts';
  suggestedRate: number | null;
  suggestedWeeklyDiscountPct: number | null;
  suggestedMonthlyDiscountPct: number | null;
  suggestedMinimumStay: number | null;
  confidence: 'low' | 'medium' | 'high';
  reasoning: string;
  missing: string;
  eventNote?: string | null;
  events?: string | null;
  eventSources?: { title: string; uri: string }[];
  eventsError?: string | null;
}

export const askSuggestion = (listingId: string, from: string, to: string) =>
  call<{ ok: boolean; suggestion?: Suggestion; message?: string; error?: string }>('/api/suggest', {
    method: 'POST', body: JSON.stringify({ listingId, from, to })
  });

export interface ChannelStatus {
  key: string; label: string; exportStatus: string | null; url: string | null; live: boolean;
}
export interface PageRead {
  ok: boolean; rating: number | null; reviews: number | null;
  nightly: number | null; source: string | null; problem: string | null;
}
export interface StoredRead {
  rating: number | null; reviews: number | null;
  /** Per night, derived from the stay total. */
  nightly: number | null;
  /** The whole stay as a guest is quoted it, fees and tax included. */
  total: number | null;
  /** Our own nightly rate for the same stay, for the comparison. */
  ourRate: number | null;
  windowStart: string | null; windowEnd: string | null; nights: number | null;
  observedAt: string; source: string | null;
}
export interface PlatformRating {
  rating: number | null; reviews: number | null; url: string | null;
  observedAt: string; source: string | null;
}
export const getMarket = (listingId: string, from: string, to: string) =>
  call<{ ok: boolean; channels?: ChannelStatus[]; page?: PageRead | null;
         ratings?: Record<string, PlatformRating>;
         stored?: StoredRead | null;
         window?: { from: string; to: string }; message?: string; error?: string }>(
    `/api/market?listingId=${listingId}&from=${from}&to=${to}`);

export const newIngestToken = () =>
  call<{ ok: boolean; ingestToken?: string; error?: string }>('/api/settings', {
    method: 'POST', body: JSON.stringify({ newIngestToken: true })
  });

export interface FeedResult {
  ok: boolean; rows: number; written: number; duplicates: number;
  unmatched: string[]; problem: string | null;
}
export const pullFeed = (url: string) =>
  call<FeedResult>('/api/feed', { method: 'POST', body: JSON.stringify({ url }) });

export interface CronResult {
  ok: boolean;
  outcomes?: { checked: number; booked: number; expired: number; stillOpen: number };
  red?: number; changed?: number; quoLive?: boolean;
  alerts?: { unit: string; edge: string; outcome: string; segments: number }[];
  error?: string;
}
export const runCron = () => call<CronResult>('/api/cron', { method: 'POST' });

export interface Claim {
  id: string; unit_id: string | null; unit_name: string | null;
  occurred_on: string; category: string | null; severity: string; status: string;
  source: string | null; description: string | null;
  /** §162: the repair work — the sum of the work orders' and purchase orders' costs on the case, computed by the
   *  server; `owner_work` the part of it charged to the owner. §167: the team enters requested / received. */
  repair_work: number; owner_work: number; resolved_on: string | null;
  requested: number; received: number; received_on: string | null; collected_via: string | null;
  created_by: string; created_at: string;
  /** The stay it is about, when there is one (§84). */
  reservation_id: string | null; reservation_label: string | null;
  /** The case on Airbnb / Booking.com / Vrbo (§88). */
  case_url: string | null;
}
export const getClaims = () => call<{ ok: boolean; claims: Claim[] }>('/api/claims');
/** §167: a case's money — requested, received (its day), how an upsell was collected — from Operations. */
export interface CaseMoneyChange { requested?: number; received?: number; receivedOn?: string; collectedVia?: string | null; category?: string | null }
export const saveCaseMoney = (id: string, change: CaseMoneyChange) =>
  call<{ ok: boolean; error?: string }>('/api/claims', { method: 'POST', body: JSON.stringify({ action: 'money', id, ...change }) });
import type { ChargeMethod, ChargeNeed, NightDay, UpsellCharge } from './lib/upsell-charge.ts';
/** 2026-11-19: an upsell carried out from its case — Hostaway hold + Stripe pay link (functions/_lib/upsell-charge.ts). */
export interface ChargePlan {
  ok: true; need: ChargeNeed; category?: string | null; charges: UpsellCharge[]; methods: ChargeMethod[];
  nightDays: NightDay[]; free: { before: number; after: number } | null; message?: string;
  stay: { channel: string; airbnb: boolean; arrival: string | null; departure: string | null; checkInHour: number | null;
          checkOutHour: number | null; guest: string | null; pets?: number; cancelled: boolean } | null;
  links: { resolution: string; reservation: string | null } | null;
}
export type ChargeMade = { ok: true; method: 'rc'; id: string; links: { resolution: string; reservation: string | null }; guestText: string; warning: null }
  | { ok: true; method: 'card'; id: string; url: string; guestText: string; warning: string | null };
type Refused = { ok: false; message?: string; error?: string };
export const getChargePlan = (claim: string) => call<ChargePlan | Refused>(`/api/upsell-charge?claim=${encodeURIComponent(claim)}`);
export const makeCharge = (body: { claim: string; amount: number; method: ChargeMethod; before?: number; after?: number; hour?: number | null }) =>
  call<ChargeMade | Refused>('/api/upsell-charge', { method: 'POST', body: JSON.stringify({ action: 'create', ...body }) });
export const rcChargeReceived = (id: string, amount: number) =>
  call<{ ok: true } | Refused>('/api/upsell-charge', { method: 'POST', body: JSON.stringify({ action: 'received', id, amount }) });
export const cancelUpsellCharge = (id: string) =>
  call<{ ok: true; notes: string[] } | Refused>('/api/upsell-charge', { method: 'POST', body: JSON.stringify({ action: 'cancel', id }) });
export const saveClaim = (body: Record<string, unknown>) =>
  call<{ ok: boolean; id?: string; error?: string }>('/api/claims', {
    method: 'POST', body: JSON.stringify(body)
  });
/** §162: Claims & upselling as money — Finance's view (`claims.money`); §167: Finance can correct the same fields. */
export interface ClaimMoney {
  id: string; unit_id: string | null; unit_name: string | null; occurred_on: string; resolved_on: string | null;
  category: string | null; status: string; source: string | null; description: string | null;
  reservation_label: string | null; case_url: string | null;
  requested: number; received: number; received_on: string | null; collected_via: string | null;
  repair_work: number; owner_work: number;
}
export const getGuestPayments = (from: string, to: string) =>
  call<{ ok: true; payments: import('./lib/guest-payments.ts').GuestPayment[] } | { ok: false; message?: string }>(`/api/guest-payments?from=${from}&to=${to}`);
export type PaymentsOverview = import('./screens/Payments.tsx').Overview;
/** Last N days, or a custom period of days (both included). */
export const getPayments = (period: { days: number } | { from: string; to: string }) =>
  call<({ ok: true } & PaymentsOverview) | { ok: false; message?: string }>(`/api/payments?${'days' in period ? `days=${period.days}` : `from=${period.from}&to=${period.to}`}`);
export const getStayPayments = (reservationId: string) =>
  call<{ ok: true; payments: import('./screens/Payments.tsx').DeskPayment[]; pending: import('./screens/Payments.tsx').Pending[];
    /** Older servers send neither. */ charges?: import('./screens/Payments.tsx').StayCharge[]; conflicts?: import('./lib/payments-match.ts').Conflict[];
    deposits?: import('./screens/Payments.tsx').Deposit[]; cardSaved?: boolean } | { ok: false; message?: string }>(`/api/payments?reservation=${encodeURIComponent(reservationId)}`);
export const paymentAction = (body: { action: 'refund' | 'release' | 'keep' | 'cancel-charge' | 'remind' | 'rc-received' | 'rc-not-there' | 'rc-link' | 'dismiss' | 'adjust-item'; id?: string; amount?: number | null; reason?: string;
  reservationId?: string; body?: string; what?: string; url?: string; item?: string; chargeId?: string; line?: number }) =>
  call<{ ok: boolean; message?: string; sent?: boolean; note?: string | null }>('/api/payments', { method: 'POST', body: JSON.stringify(body) });
export const getClaimsMoney = (from: string, to: string) =>
  call<{ ok: true; cases: ClaimMoney[] } | { ok: false; message?: string }>(`/api/claims-money?from=${from}&to=${to}`);
export const saveClaimMoney = (body: { id: string } & CaseMoneyChange) =>
  call<{ ok: boolean; message?: string }>('/api/claims-money', { method: 'POST', body: JSON.stringify(body) });
export const deleteClaim = (id: string) =>
  call<{ ok: boolean }>(`/api/claims?id=${id}`, { method: 'DELETE' });
/** Undo a removal (§86). */
export const restoreClaim = (id: string) =>
  call<{ ok: boolean; error?: string }>('/api/claims', { method: 'POST', body: JSON.stringify({ action: 'restore', id }) });

export interface Cleaning {
  key: string; unit_id: string | null; unit_name: string;
  checkout_on: string; cleaner: string | null; guest: string | null;
  price: string | null; deep: boolean; urgency: string | null;
  /** From the sheet's Notes column, which is about the RESERVATION. */
  reservation_note: string | null;
  assignment: 'assigned' | 'tbd' | 'not_needed';
  future?: boolean;
  checkout_time?: string | null;
  /** 'rule', 'override:<email>', 'sheet', 'history'… — who chose the cleaner. */
  decided_by?: string | null;
  /** 'checkout', or a manual clean's kind (§79). */
  kind?: string | null;
  /** Flagged by hand (§122) — the cleaner reads it; corrected by the team (§123); held after a cancellation (§123). */
  flag_note?: string | null; edit_note?: string | null; needs_confirm?: string | null;
}
export interface ExcludedCleaning {
  key: string; unit_name: string; checkout_on: string; cleaner: string | null;
  price: string | null; void_reason: string;
}
export type CleaningScope = 'done' | 'scheduled' | 'all';
export const getCleanings = (
  from = '', scope: CleaningScope = 'done', cleaners: string[] = [],
  to = '', include: string[] = []
) =>
  call<{ ok: boolean; today: string; scope: CleaningScope; sheetUrl: string | null;
         selected: string[];
         cleaners: { cleaner: string; n: number }[];
         states: Record<string, number>;
         cleanings: Cleaning[]; excluded: ExcludedCleaning[]; doneCount: number; scheduledAhead: number }>(
    `/api/cleaning-log?from=${from}&to=${to}&scope=${scope}` +
    `&cleaners=${encodeURIComponent(cleaners.join(','))}` +
    `&include=${include.join(',')}`);

/* ── operations ───────────────────────────────────────────────────── */

import type { AssignRule, BoardRow, BoardSummary, Cleaner, OpsRules, UnitInspection } from './lib/operations.ts';
import type { TimePush } from './lib/stay-time.ts';

export interface InspectionEntry {
  id: string; date: string; unit: string; by: string; result: string; notes: string;
  reservationId: string | null;
  /** §133: walked as a checklist and not finished; has a checklist report. */
  started?: boolean; checklist?: boolean;
  /** §135: sent from the inspector's link (who sent it) — waiting for the team's review. */
  sentBy?: string | null;
}
export interface NoteEntry {
  resId: string; kind: 'checkin' | 'checkout'; unit: string | null; guest: string | null;
  checkIn: string | null; notes: string; source: string; by: string; loggedAt: string;
}
export interface HostNotePush { resId: string; outcome: string; detail: string | null; at: string }
export interface OperationsResponse {
  ok: boolean; role: string; permissions: string[]; mode: 'shadow' | 'live';
  today: string; end: string; days: number; timeZone: string;
  /** The last day the next booking after each checkout was looked for. */
  lookaheadTo: string;
  sheetUrl: string | null; showMoney: boolean;
  rows: BoardRow[]; summary: BoardSummary; panel: UnitInspection[];
  inspectionLog: { done: InspectionEntry[]; scheduled: InspectionEntry[] };
  noteLog: NoteEntry[]; pushes: HostNotePush[];
  /** The latest time sent to the Hostaway reservation, by `${resId}:${checkin|checkout}`. */
  timePushes: Record<string, TimePush>;
  rules: OpsRules; extraInspectors: string[]; roster: Cleaner[];
  /** Which rule decides who cleans (§121). */
  assignRule: AssignRule;
  /** What cleaners can already see on their page (§127) — the board marks it 👁. */
  crewView?: { published: boolean; autoDays: number; days: number };
  /** Units whose guests must have an ID and agreement on file (§73), by listing ID. */
  guestDocUnits: string[];
  /** Cleans no checkout scheduled (§79), in the window. */
  manualCleans: ManualClean[];
  /** Cleans flagged by hand (§124), by record key (reservation ID or MAN-n): the note the cleaner reads. */
  flags: Record<string, { note: string; by: string | null }>;
  /** §133: what an inspection asked each clean to do, by its key (reservation or MAN-n). */
  cleanTasks?: Record<string, string[]>;
  sheet: { ok: boolean; problem: string | null; warning: string | null } | null;
  recorded: number | null; tookMs: number;
  error?: string; message?: string;
}
type Fail = { ok: false; error?: string; message?: string };

export type ManualCleanKind = 'early_departure' | 'mid_stay' | 'extra';
export interface ManualClean {
  key: string; unitId: string | null; unit: string; date: string; cleaner: string | null; assignment: string;
  price: number | null; deep: boolean; kind: ManualCleanKind; resId: string | null; guest: string | null;
  note: string | null; by: string | null;
}
export interface StayOnDay { resId: string; guest: string; arrival: string; departure: string; channel: string }
export const getStaysOnDay = (unitId: string, date: string) =>
  call<{ ok: true; stays: StayOnDay[] } | Fail>(`/api/stays?unitId=${encodeURIComponent(unitId)}&date=${date}`);
export const manualClean = (body: Record<string, unknown>) =>
  call<{ ok: true; key?: string; price?: number | null; restored?: boolean } | Fail>('/api/manual-clean', {
    method: 'POST', body: JSON.stringify(body)
  });

export interface CalendarLogResponse {
  runs: import('./lib/calendar-watch.ts').ChangeRun[];
  units: Record<string, string>;
  watchingSince: string | null;
  lastLook: string | null;
  days: number;
}
export const getCalendarLog = (days = 90) => call<CalendarLogResponse>(`/api/calendar-log?days=${days}`);

export const getOperations = (days = 10, refresh = false) =>
  call<OperationsResponse>(`/api/operations?days=${days}${refresh ? '&refresh=1' : ''}`);

export interface TurnoverSet {
  assignment?: 'assigned' | 'tbd' | 'not_needed' | null; cleaner?: string | null;
  deep?: boolean | null; checkoutTime?: string | null; checkinTime?: string | null;
}
export const saveTurnover = (body: {
  resId: string; set?: TurnoverSet;
  note?: { kind: 'checkin' | 'checkout'; text: string };
  unitId?: string; unit?: string; guest?: string; checkIn?: string;
  resendTime?: 'checkin' | 'checkout';
  /** A time change checked with the cleaner (§156): who said yes, and the night to close after a late check-out. */
  timeCheck?: { checkedWith: string; cleaner: string | null; blockNight: string | null };
}) => call<{ ok: true; push: 'queued' | 'shadow' | 'archived'; time: 'queued' | null } | Fail>('/api/turnover', {
  method: 'POST', body: JSON.stringify(body)
});

export const logInspection = (body: {
  id?: string; unit: string; date: string; inspector: string; result: string | null;
  notes: string; reservationId?: string | null;
}) => call<{ ok: true } | Fail>('/api/inspections', {
  method: 'POST', body: JSON.stringify({ action: 'log', ...body })
});
export const scheduleInspections = () =>
  call<{ ok: true; proposed: number; added: number } | Fail>('/api/inspections', {
    method: 'POST', body: JSON.stringify({ action: 'schedule' })
  });
export const rescheduleInspection = (id: string, date: string, inspector?: string) =>
  call<{ ok: true } | Fail>('/api/inspections', {
    method: 'POST', body: JSON.stringify({ action: 'reschedule', id, date, inspector })
  });
export const cancelInspection = (id: string) =>
  call<{ ok: true } | Fail>(`/api/inspections?id=${id}`, { method: 'DELETE' });

export interface OpsSettings {
  /** §136: what cleaners get at each active unit — presence only, never a code. */
  access?: { unit: string; recordId: string | null; lockType: string | null; kind: string | null;
             missing: ('address' | 'access' | 'code' | 'lockbox' | 'wifi')[];
             has: { address: boolean; code: 'repository' | 'hostaway' | null; lockbox: boolean; fob: string | null; wifi: boolean } }[];
  ok: true; mode: 'shadow' | 'live'; rules: OpsRules; defaults: OpsRules;
  extraInspectors: string[]; roster: Cleaner[]; guestDocUnits: string[];
  assignRule: AssignRule;
  /** The schedule on the crew pages (§122). */
  crewCalendar: boolean; crewCalendarDays: number;
  /** Unpublished, the rule's picks show on a cleaner's page this many days ahead (§127). */
  crewAutoDays: number;
  /** Zone → its active units' names (§121). */
  zones: Record<string, string[]>;
  counts: { inspections: number; notes: number; overrides: number };
  hostawayTasks: HostawayTasksState;
}
/** §93: work ↔ Hostaway tasks, as Setup shows it. */
export interface HostawayTasksState { mode: 'off' | 'mirror'; pulledAt: string | null; linked: number; errors: number; imported: number; unsent: number }
export const getOpsSettings = () => call<OpsSettings | Fail>('/api/ops-settings');
export const saveOpsSettings = (body: Record<string, unknown>) =>
  call<{ ok: true; mode?: string; adopted?: number } | Fail>('/api/ops-settings', {
    method: 'POST', body: JSON.stringify(body)
  });
export interface CutoverPreview {
  roster: { name: string; tier: string }[]; rules: Record<string, number> | null;
  inspectors: string[]; inspections: { done: number; scheduled: number }; notes: number;
  problems: string[];
}
/** The board under a proposed roster and rules, by levels (or stars), against the board as it is (§121, §125). */
export interface AssignPreview {
  from: string; to: string; rule: AssignRule; proposedRule: AssignRule; cleans: number; changed: number;
  /** Cleans left TBD waiting for a booking under the proposal (§125). */
  waiting?: number;
  changes: { date: string; unit: string; resId: string; required: number | string | null; now: string | null; then: string | null;
             priceNow: number | null; priceThen: number | null; below: boolean; manual: boolean }[];
  unassigned: { now: number; then: number };
  cost: { now: number; then: number }; unpriced: { now: number; then: number };
}
export const previewAssign = (roster: Cleaner[], rules: Record<string, unknown>, rule: 'levels' | 'zones' = 'levels') =>
  call<{ ok: true; preview: AssignPreview } | Fail>('/api/ops-settings', {
    method: 'POST', body: JSON.stringify({ action: 'previewAssign', roster, rules, rule })
  });
export const cutoverImport = (commit: boolean) =>
  call<{ ok: true; dryRun: boolean; preview: CutoverPreview } | Fail>('/api/ops-settings', {
    method: 'POST', body: JSON.stringify({ action: 'import', commit })
  });

/* ── the crew pages (§122) ────────────────────────────────────────── */

import type { CrewClean, CrewExtra, Invoice, InvoicePeriod, Movement, Period } from './lib/crew.ts';

export interface CrewUpcoming {
  /** §133: what an inspection asked this clean to do. */
  tasks?: string[];
  key: string; date: string; unit: string; beds: number | null; time: string; deep: boolean;
  sameDay: boolean; checkIn: string | null; price: number | null; manual: string | null;
  /** When the cleaner confirmed it (owner, 2026-10-17); null = not yet. */
  accepted?: string | null;
}
export interface CrewPage {
  /** `level` only reaches the team's view (§122): cleaners are not shown their rating. */
  cleaner: { name: string; level?: 'high' | 'standard' | 'manual'; invoicePeriod: InvoicePeriod; active: boolean; lang: 'en' | 'es' };
  today: string; periods: Period[]; period: Period;
  cleans: CrewClean[]; extras: CrewExtra[]; invoice: Invoice; extraFrom: string;
  /** Published SOPs for the cleaner's page (§128). */
  help?: { title: string; purpose: string | null; steps: { text: string; detail?: string }[]; body: string | null; lang?: 'en' | 'es' }[];
  /** §134: what they can report — the supplies and the units. */
  supplies?: { items: SupplyItem[]; units: { id: string; name: string }[] };
  /** §134: each recent or coming clean's photos and done, by key. */
  field?: Record<string, CleanFieldState>;
  /** §136: how to get in, for today's cleans only; the address of the coming ones. */
  access?: Record<string, import('./lib/unit-access.ts').UnitAccess>;
  /** §150: where each clean's supplies come from (label only; the code is in today's `access`). */
  places?: Record<string, NonNullable<import('./lib/unit-access.ts').UnitAccess['supplies']>>;
  addresses?: Record<string, string>;
  /** §134: the photos of those cleans (ids for crewPhoto), by key. */
  fieldPhotos?: Record<string, { id: string; stage: 'before' | 'after' }[]>;
  upcoming: {
    enabled: boolean; days: number; through: string | null; rows: CrewUpcoming[]; problem: string | null;
    autoDays: number; confirmed: { at: string; through: string } | null; movements: Movement[];
    /** A fast answer without the schedule — the full one is on its way. */
    loading?: boolean;
  };
}
export interface CrewSchedule {
  enabled: boolean; autoDays: number; confirmed: { at: string; by: string; through: string } | null;
  movements: (Movement & { cleaner: string })[]; problem: string | null;
}
/**
 * Whose page it is is decided by the server — by the sign-in, or by the
 * secret link (`token`), which goes to its own route and nowhere else.
 */
const crewPath = (token?: string | null) => token ? '/api/crew-link' : '/api/crew';
const crewHeaders = (token?: string | null): Record<string, string> => token ? { 'X-Crew-Token': token } : {};
export const getCrew = (period?: string | null, token?: string | null) =>
  call<({ ok: true } & CrewPage) | Fail>(`${crewPath(token)}${period ? `?period=${period}` : ''}`, { headers: crewHeaders(token) });
export const crewAction = (body: Record<string, unknown>, token?: string | null) =>
  call<{ ok: true } | Fail>(crewPath(token), { method: 'POST', headers: crewHeaders(token), body: JSON.stringify(body) });
/** An extra with evidence, or more evidence on one: multipart, so the browser sets the boundary. */
export async function crewUpload(fields: Record<string, string>, files: File[], token?: string | null) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append('file', f);
  const res = await fetch(crewPath(token), { method: 'POST', headers: crewHeaders(token), body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as { ok: true } | Fail;
}

/* ── inventory (§134) ─────────────────────────────────────────────── */

export interface SupplyItem { id: string; name: string; measure: string; category: string }
export interface InvItemRow extends SupplyItem { perClean: number | null; reorderAt: number | null; active: boolean;
  /** §150: supplies are what cleans consume; furniture is the house's things. */ kind?: 'supply' | 'furniture';
  /** Where to buy it; `pack` = how many of its measure come in one (a Walmart/Amazon product, owner 2026-10-15). */ buyOptions?: { label: string; url: string; pack?: number | null }[];
  /** Owner, 2026-10-14: `name` reads "Name — Size"; `baseName` and `size` are what is edited. */ baseName?: string; size?: string | null }
export interface InvLevel {
  itemId: string; qty: number | null; countedAt: string | null; missingSince: string | null;
  /** §150: the average per clean of what cleaners reported, over the units this place supplies (else the item's estimate). */
  perClean: number | null; learned: boolean; reportedCleans: number;
  /** What the next cleans of its units will take out; the minimum here (`minOwn`: set for this place, else the item's). */
  need: number; min: number | null; minOwn: boolean; toOrder: number;
  /** A closet refilled from a storage (owner, 2026-10-15): what to move into it from there — it is not bought for. */
  toRefill?: number;
}
/** A place (§150): a Repository record `table/ROW-id` — a storage or a house's closet; null = moves of units with no place. */
export interface InvPlace { place: string | null; name: string; self: boolean;
  /** Owner, 2026-10-15: a storage (or a house's closet) holds supplies; a house holds its furniture. One key can be both views. */
  view?: 'storage' | 'house';
  /** A house: where its supplies come from (a storage key, or its own key when it keeps its closet). */
  supplies?: string | null; units: { id: string; name: string; recordId: string | null; cleansAhead: number }[]; items: InvLevel[];
  /** A closet refilled from a storage: that storage's key. A storage: the closets it refills (owner, 2026-10-15). */
  from?: string | null; refills?: string[];
  /** §150: items "not kept here". */ hidden: string[];
  /** The latest photos / note of how the place looked at a count (owner, 2026-10-14). */
  look?: { note: string | null; photos: { name: string; url: string }[]; byName: string; counted: number; at: string } | null }
export interface InvMove {
  id: string; item: string; place: string | null; unit: string | null; kind: 'count' | 'used' | 'purchase' | 'adjust' | 'missing' | 'taken'; qty: number;
  note: string | null; byName: string; source: 'team' | 'cleaner' | 'link'; photos: { name: string; url: string }[]; at: string;
}
export interface Inventory {
  items: InvItemRow[]; places: InvPlace[]; recent: InvMove[]; aheadDays: number; windowDays: number;
  /** Active units whose Repository `storage` is blank or names no record (§150). */
  unassigned: { id: string; name: string; recordId: string | null; cleansAhead: number }[];
  /** Orders (shopping to-dos) not closed, with their lines — a purchase can start from one (§150). */
  orders: { todoId: string; title: string; lines: { itemId: string; place: string; qty: number; /** where it is bought, when not its linked store */ at?: string }[]; at: string; purchases: number;
    /** The to-do's listing and what was asked (its description) — the cart opens the same anywhere. */ unitIds?: string[] | null; asked?: string | null }[];
  /** The field's open to-dos (a clean's supplies request, a problem) an order can be attached to (§150). */
  fieldTodos: { id: string; title: string; group: 'problem' | 'request' }[];
  /** The order kept as a draft (§150), if any. */
  draft: { lines: { itemId: string; place: string; qty: number; at?: string }[]; forTodo: string | null; savedBy: string; savedAt: string } | null;
  /** Setup → Inventory: a "Low stock at <place>" to-do on its own. */
  lowStockTasks: boolean;
  /** §150: purchases someone paid with their own money, not paid back yet. */
  toPayBack: { id: string; paidBy: string; total: number; note: string | null; todo: string | null; at: string; photos: { name: string; url: string }[] }[];
}
export const getInventory = () => call<({ ok: true } & Inventory) | Fail>('/api/inventory');
export const inventoryAction = (body: Record<string, unknown>) =>
  call<({ ok: true; todoId?: string; itemId?: string } & Inventory) | Fail>('/api/inventory', { method: 'POST', body: JSON.stringify(body) });
/** A purchase with its receipt (multipart, §150). */
export const inventoryUpload = (form: FormData) =>
  fetch('/api/inventory', { method: 'POST', body: form }).then(r => r.json() as Promise<({ ok: true } & Inventory) | Fail>);
export const inventoryItemAction = (body: Record<string, unknown>) =>
  call<{ ok: true; items: InvItemRow[] } | Fail>('/api/inventory-items', { method: 'POST', body: JSON.stringify(body) });

/** Whoever helps on one clean, by the link the cleaner sent (§134): no account, the token is the only credential. */
/** A clean as the field reports it (§134): photos before/after (in Drive) and done. */
export interface CleanFieldState {
  before: number; after: number; folderUrl: string | null; done: { by: string; at: string } | null;
  /** The required "what I took from the storage" step: lines, or nothing — null until answered. */
  supplies: { lines: number; none: boolean } | null;
}
export interface ReportTeam {
  team: string; lang: 'en' | 'es'; items: SupplyItem[]; clean: { unit: string; date: string; until: string }; state?: CleanFieldState;
  /** §136: how to get in, while the link lasts. */ access?: import('./lib/unit-access.ts').UnitAccess | null;
}
export const getReportLink = (token: string) =>
  call<({ ok: true } & ReportTeam) | Fail>('/api/report-link', { headers: { 'X-Report-Token': token } });
/** Any field report — JSON fields, plus photos when there are some (multipart, the browser sets the boundary). */
export async function sendFieldReport(url: string, headers: Record<string, string>, fields: Record<string, string>, files: File[]) {
  const init: RequestInit = files.length
    ? { method: 'POST', headers, body: (() => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); for (const x of files) f.append('file', x); return f; })() }
    : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
  const res = await fetch(url, init);
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as { ok: true; state?: CleanFieldState } | Fail;
}
export const crewReport = (fields: Record<string, string>, files: File[], token?: string | null) =>
  sendFieldReport(crewPath(token), crewHeaders(token), fields, files);
export interface CleanLink { link: string; unit: string; date: string; expires: string }
export const crewCleanLink = (key: string, token?: string | null) =>
  call<({ ok: true } & CleanLink) | Fail>(crewPath(token), { method: 'POST', headers: crewHeaders(token), body: JSON.stringify({ action: 'cleanLink', key }) });

/** Money paid in the field, waiting for the team's approval before it reaches Costs (§137). */
export interface FieldExpense {
  id: string; source: 'cleaner' | 'link' | 'vendor'; byName: string; cleaningKey: string | null; todoId: string | null;
  unitId: string | null; unit: string | null; category: string; amount: number; description: string; photos: { name: string; url: string }[]; at: string;
}

export interface PendingExtra {
  id: string; cleaner: string; key: string; amount: number; description: string; createdAt: string;
  unit: string; date: string; price: number | null;
  files?: { id: string; name: string; url: string }[];
}
/** A clean held after a cancellation on or after arrival (§123), waiting for a person. */
export interface ToConfirm { key: string; unit: string; date: string; beds: number | null; deep: boolean; guest: string | null; note: string }
export const getCrewAdmin = (cleaner?: string | null, period?: string | null, to?: string | null, fast = false) =>
  call<{ ok: true; pending: PendingExtra[]; fieldPending?: FieldExpense[]; page: CrewPage | null; schedule: CrewSchedule | null; toConfirm: ToConfirm[];
          payout?: import('./lib/payouts.ts').Payout | null } | Fail>(
    `/api/crew-admin?${new URLSearchParams({ ...(cleaner ? { cleaner } : {}), ...(period ? { period } : {}), ...(period && to ? { to } : {}), ...(fast ? { fast: '1' } : {}) })}`);
/** A cleaner's page through the same server code that answers the cleaner — for "View as cleaner". */
export const getCrewAsCleaner = (cleaner: string, period?: string | null) =>
  call<({ ok: true } & CrewPage) | Fail>(`/api/crew-admin?${new URLSearchParams({ view: 'cleaner', cleaner, ...(period ? { period } : {}) })}`);
/**
 * One photo of a clean, as an object URL for an <img> (§134): fetched with the page's own credential —
 * the secret link's header, the sign-in, or the team's preview — since an <img> cannot send a header.
 */
export async function crewPhoto(id: string, door: { token?: string | null; asCleaner?: string }): Promise<string> {
  const url = door.asCleaner ? `/api/crew-admin?${new URLSearchParams({ view: 'cleaner', cleaner: door.asCleaner, photo: id })}`
    : `${crewPath(door.token)}?photo=${encodeURIComponent(id)}`;
  const res = await fetch(url, { headers: crewHeaders(door.token) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}
export const crewAdminAction = (body: Record<string, unknown>) =>
  call<{ ok: true } | Fail>('/api/crew-admin', { method: 'POST', body: JSON.stringify(body) });
export const crewLink = (name: string, revoke = false) =>
  call<{ ok: true; link: string | null } | Fail>('/api/ops-settings', {
    method: 'POST', body: JSON.stringify({ action: 'crewLink', name, revoke })
  });

/* ── inspections as a checklist (§133) ───────────────────────────── */

import type { Area, AreaDef, CheckResult, InspectionItem, Outcome, Section, UnitType } from './lib/inspection.ts';

export interface RunCheck {
  id: string; itemId: string | null; area: Area; n: number; label: string; result: CheckResult | null;
  note: string | null; photos: { name: string; url: string }[]; outcome: Outcome | null;
  /** §150: what to buy, when it is bought — a supply and how many. */
  supplyId?: string | null; supplyQty?: number | null;
  todoId?: string | null; cleanTaskId?: string | null;
}
export interface InspectionRunData {
  inspection: { id: string; unitId: string | null; unit: string; date: string; inspector: string | null;
                result: string | null; notes: string | null; finished: boolean };
  sections: Section[]; rooms: { bedrooms: number; bathrooms: number };
  checks: RunCheck[]; nextClean: { key: string; date: string; cleaner: string | null } | null;
  inspectors: string[]; today: string;
  /** §150: the supplies list, for the 🔍 on a purchase. */
  supplies?: { id: string; name: string; measure: string }[];
}
export const getRun = (id: string) => call<({ ok: true } & InspectionRunData) | Fail>(`/api/inspection-run?id=${encodeURIComponent(id)}`);
export const runAction = <T extends object = Record<string, unknown>>(body: Record<string, unknown>) =>
  call<({ ok: true } & T) | Fail>('/api/inspection-run', { method: 'POST', body: JSON.stringify(body) });
/** Photos onto one finding: multipart, so the browser sets the boundary. */
export async function runPhotos(inspectionId: string, checkId: string, files: File[]) {
  const form = new FormData();
  form.append('inspectionId', inspectionId); form.append('checkId', checkId);
  for (const f of files) form.append('file', f);
  const res = await fetch('/api/inspection-run', { method: 'POST', body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as
    { ok: true; photos: { name: string; url: string }[] } | Fail;
}
/* §135: the inspector's link — /report#i=<token>, through the field door (/api/report-link). */
export interface InspectLinkData {
  inspection: { unit: string; date: string; inspector: string | null; until: string };
  sections: Section[]; checks: RunCheck[]; lang: 'en' | 'es'; sent: { at: string; by: string } | null;
}
const inspectHeaders = (token: string) => ({ 'X-Inspect-Token': token });
export const getInspectLink = (token: string) =>
  call<({ ok: true } & InspectLinkData) | Fail>('/api/report-link', { headers: inspectHeaders(token) });
export const inspectAction = (token: string, body: Record<string, unknown>) =>
  call<({ ok: true; checkId?: string } & InspectLinkData) | Fail>('/api/report-link', {
    method: 'POST', headers: { ...inspectHeaders(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export async function inspectPhotos(token: string, reporter: string, checkId: string, files: File[]) {
  const form = new FormData();
  form.append('reporter', reporter); form.append('checkId', checkId);
  for (const f of files) form.append('file', f);
  const res = await fetch('/api/report-link', { method: 'POST', headers: inspectHeaders(token), body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as ({ ok: true } & InspectLinkData) | Fail;
}
export interface InspectionLink { link: string; unit: string; date: string; expires: string }
export const inspectionLinkFor = (inspectionId: string) => runAction<InspectionLink>({ action: 'link', inspectionId });
/** The checklist setup (§138): items, areas, and the active units with house/apartment from the Repository. */
export interface ChecklistSetupData { ok: true; items: InspectionItem[]; areas: AreaDef[]; units: { id: string; name: string; type: UnitType }[]; switchedOff?: boolean;
  /** §150: what a "purchase" item can preset. */ supplies: { id: string; name: string; measure: string }[] }
export const getInspectionItems = () => call<ChecklistSetupData | Fail>('/api/inspection-items');
export const saveInspectionItem = (body: Record<string, unknown>) =>
  call<ChecklistSetupData | Fail>('/api/inspection-items', { method: 'POST', body: JSON.stringify(body) });

export interface Vendor { id: string; name: string; trade: string | null; phone: string | null; email: string | null; notes: string | null; active: boolean }
export const getVendors = () => call<{ ok: true; vendors: Vendor[] } | Fail>('/api/vendors');
export const saveVendor = (body: Record<string, unknown>) =>
  call<{ ok: true; vendors: Vendor[] } | Fail>('/api/vendors', { method: 'POST', body: JSON.stringify(body) });

/* ── the Data Repository ──────────────────────────────────────────── */

export interface RepoColumn {
  key: string; title: string; type: string; group: string;
  required: boolean; unique: boolean; options: string[] | null;
  reference: { table: string; column: string } | null;
  editable: boolean; system: boolean;
}
export interface RepoTable {
  key: string; title: string; section: string; idPrefix: string;
  nameFields: string[]; columns: RepoColumn[];
}
export interface RepoSection { key: string; title: string; tables: RepoTable[] }
export type RepoRow = Record<string, string | number | boolean>;
export interface RepoFile {
  fileId: string; name: string; mimeType: string; size: number; url: string; updatedAt: string;
  /** Set when the file lives in Drive (removing it trashes it there); absent for a pasted link. */
  driveFileId?: string | null;
}
type RepoFail = { ok: false; error?: string; message?: string };

export type RepoArchived = RepoTable & { sectionTitle: string; archivedAt: string };
export const getRepoMeta = () =>
  call<{ ok: true; meta: { sections: RepoSection[]; archived?: RepoArchived[] }; appUrl: string | null } | RepoFail>(
    '/api/repository?op=meta');
export const getRepoRows = (table: string, archived = false) =>
  call<{ ok: true; total: number; rows: RepoRow[]; tookMs: number } | RepoFail>(
    `/api/repository?op=list&table=${encodeURIComponent(table)}${archived ? '&archived=1' : ''}`);
export const getRepoDocs = (table: string, id: string, column: string) =>
  call<{ ok: true; folderUrl: string; files: RepoFile[] } | RepoFail>(
    `/api/repository?op=docs&table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}` +
    `&column=${encodeURIComponent(column)}`);
export interface RepoHit { section: string; table: string; title: string; total: number; rows: RepoRow[]; problem?: string }
export const searchRepo = (q: string) =>
  call<{ ok: true; q: string; results: RepoHit[]; searched: number } | RepoFail>(
    `/api/repository?op=search&q=${encodeURIComponent(q)}`);
export const revealRepoSecret = (table: string, id: string, column: string) =>
  call<{ ok: true; value: string } | RepoFail>('/api/repository-reveal', {
    method: 'POST', body: JSON.stringify({ table, id, column })
  });

/* ── roles ────────────────────────────────────────────────────────── */

export const can = (permissions: string[] | null | undefined, key: string) =>
  !!permissions && (permissions.includes('*') || permissions.includes(key));

export const getRoles = () =>
  call<{ ok: true; roles: RoleDef[]; catalog: PermissionDef[] } | { ok: false; message?: string }>('/api/roles');
export const saveRole = (role: { key?: string; name: string; permissions: string[] }) =>
  call<{ ok: true; key: string } | { ok: false; message?: string }>('/api/roles', {
    method: 'POST', body: JSON.stringify(role)
  });
export const deleteRole = (key: string) =>
  call<{ ok: true } | { ok: false; message?: string }>(`/api/roles?key=${encodeURIComponent(key)}`, { method: 'DELETE' });

/* ── the Data Repository: writes ──────────────────────────────────── */

export const repoEdit = (body: Record<string, unknown>) =>
  call<{ ok: true; data: any } | { ok: false; message?: string }>('/api/repository-edit', {
    method: 'POST', body: JSON.stringify(body)
  });
export const repoStructure = (body: Record<string, unknown>) =>
  call<{ ok: true; data: any } | { ok: false; message?: string }>('/api/repository-structure', {
    method: 'POST', body: JSON.stringify(body)
  });
/* §149, §155: Repository → Units against the live Hostaway listings, by section. */
export interface RepoCheckDef { key: string; label: string; section: import('./lib/repo-checks.ts').SectionKey; note: string; send: boolean; fields: string[]; long: boolean }
export interface RepoCheckUnit {
  unitId: string; unit: string; table: string | null; recordId: string | null; record: string | null;
  checks: import('./lib/repo-checks.ts').CheckResult[];
}
export const getRepoCheck = () =>
  call<{ ok: true; sections: typeof import('./lib/repo-checks.ts').SECTIONS; checks: RepoCheckDef[]; units: RepoCheckUnit[] } | { ok: false; message?: string }>('/api/repository-check');
/** §170: every active unit's missing data, worst first — read-only. */
export interface MissingRule { key: string; label: string; severity: import('./lib/missing-data.ts').Severity; why: string; where: 'repository' | 'hostaway' }
/** Repository → Check-in builder (2026-11-09). */
type CS = import('./lib/checkin.ts').CheckinStep; type HI = import('./lib/checkin.ts').HouseItem;
export type CheckinList = { units: { id: string; name: string; steps: number; uses: string | null }[]; shared: { id: string; title: string; steps: number; users: number }[] };
export const getCheckinUnits = () => call<({ ok: true } & CheckinList) | { ok: false; message?: string }>('/api/checkin-guide');
export type CheckinGuide = { unitName: string; steps: CS[]; house: HI[]; uses: string | null; shared?: boolean; users?: { id: string; name: string }[];
  sharedPart: { id: string; title: string; steps: CS[]; house: HI[] } | null; record: import('./lib/guest-portal.ts').GuestGuide | null;
  recordVals?: Record<string, unknown> | null; recordRef: { table: string; id: string } | null; updatedAt: string | null; updatedBy: string | null };
export const getCheckinGuide = (unit: string) => call<({ ok: true } & CheckinGuide) | { ok: false; message?: string }>(`/api/checkin-guide?unit=${encodeURIComponent(unit)}`);
export const saveCheckinGuide = (body: { unit: string; steps: CS[]; house: HI[]; uses?: string | null; title?: string; copiedFrom?: string }) =>
  call<{ ok: true; unit: string; steps: CS[]; house: HI[]; uses: string | null } | { ok: false; message?: string }>('/api/checkin-guide', { method: 'POST', body: JSON.stringify(body) });
/** A step photo into the record's "Check-in photos" Drive folder; the step keeps the id on Save. */
export async function uploadCheckinPhoto(unit: string, file: File): Promise<{ ok: true; id: string } | { ok: false; message?: string }> {
  const f = new FormData(); f.append('unit', unit); f.append('file', file);
  const r = await fetch('/api/checkin-photo', { method: 'POST', body: f });
  return await r.json().catch(() => ({ ok: false, message: `HTTP ${r.status}` })) as { ok: true; id: string } | { ok: false; message?: string };
}
/** On an open demo link (?house=<signed>) photos come through the public door with the same token. */
export const checkinPhotoUrl = (id: string) => {
  const st = stayToken();
  if (st) return `/api/report-link?stay=${encodeURIComponent(st)}&photo=${encodeURIComponent(id)}`;
  const h = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('house') : null;
  return h ? `/api/report-link?house=${encodeURIComponent(h)}&photo=${encodeURIComponent(id)}` : `/api/checkin-photo?id=${encodeURIComponent(id)}`;
};
export const getMissingData = () =>
  call<{ ok: true; units: import('./lib/missing-data.ts').UnitGaps[]; counts: Record<import('./lib/missing-data.ts').Severity, number>;
         hostawayError: string | null; rules: MissingRule[]; at: string } | { ok: false; message?: string }>('/api/missing-data');
export const fixRepoCheck = (body: { unitId: string; checks?: string[]; to?: 'repository' | 'hostaway'; op?: 'draft-adds' }) =>
  call<{ ok: true; unit: RepoCheckUnit } | { ok: false; message?: string }>('/api/repository-check', {
    method: 'POST', body: JSON.stringify(body)
  });
/** A file to Drive, through Kaizen (§72). Multipart, so not through `call`'s JSON headers. */
export async function uploadRepoFile(table: string, id: string, column: string, file: File) {
  const form = new FormData();
  form.set('table', table); form.set('id', id); form.set('column', column); form.set('file', file);
  const res = await fetch('/api/repository-upload', { method: 'POST', body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as
    { ok: true; data: { fileId: string; url: string } } | { ok: false; message?: string };
}

/* ── Monday import (§74) ──────────────────────────────────────────── */

type ImportRead = { ok: true; name: string; rows: string[][] } | { ok: false; message?: string };
export async function importReadFile(file: File): Promise<ImportRead> {
  const form = new FormData();
  form.set('file', file);
  const res = await fetch('/api/repository-import', { method: 'POST', body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as ImportRead;
}
export const importReadLink = (link: string) =>
  call<ImportRead>('/api/repository-import', { method: 'POST', body: JSON.stringify({ op: 'read', link }) });
export const importCommit = (body: Record<string, unknown>) =>
  call<{ ok: true; key: string; records: number; secrets: number } | { ok: false; message?: string }>(
    '/api/repository-import', { method: 'POST', body: JSON.stringify({ ...body, op: 'commit' }) });

/* ── Google Drive (§72) ───────────────────────────────────────────── */

export interface DriveStatus {
  ok: true; clientId: string | null; hasSecret: boolean; connected: boolean; email: string | null;
  redirectUri: string; quota: { usage: number; limit: number | null } | null; problem: string | null;
  guestRootId: string | null;
}
export const getDrive = () => call<DriveStatus | { ok: false; error?: string }>('/api/google-drive');
export const driveAction = (body: Record<string, unknown>) =>
  call<{ ok: true; url?: string } | { ok: false; error?: string }>('/api/google-drive', {
    method: 'POST', body: JSON.stringify(body)
  });

/* ── to-dos (§76) ──────────────────────────────────────────────────── */

export type { Todo } from './lib/todos.ts';
type TodosResult = { ok: true; todos: import('./lib/todos.ts').Todo[] } | { ok: false; message?: string };
export interface HostawaySync { skipped?: string; changed: number; imported: number; unlinked: number; retried: number }
/** §94: Hostaway's users — owners and supervisors are theirs. */
export interface Person { id: number; name: string; email: string | null }
export const getPeople = () => call<{ ok: boolean; people?: Person[] }>('/api/todos?people=1');
/** §93: ask Hostaway for what the team changed there (at most every two minutes unless forced). */
export const syncHostawayTasks = (force = false) =>
  call<{ ok: true; sync: HostawaySync; todos: import('./lib/todos.ts').Todo[] } | { ok: false; message?: string }>('/api/todos', {
    method: 'POST', body: JSON.stringify({ action: 'hostawaySync', force }) });
export const getTodos = (claimId?: string) =>
  call<TodosResult>(`/api/todos${claimId ? `?claim=${encodeURIComponent(claimId)}` : ''}`);
/** Owner, 2026-10-28: one to-do however old, with its parent and sub-tasks — opened from a line in Costs. */
export const getTask = (id: string) => call<TodosResult>(`/api/todos?task=${encodeURIComponent(id)}`);
/** The done log (§87): closed (and optionally removed) work in a range of days. */
export const getDoneLog = (from: string, to: string, removed: boolean) =>
  call<{ ok: true; rows: import('./lib/todos.ts').AuditRow[] } | { ok: false; message?: string }>(
    `/api/todos?history=1&from=${from}&to=${to}${removed ? '&removed=1' : ''}`);
export const todoAction = (body: Record<string, unknown>) =>
  call<TodosResult & { id?: string }>('/api/todos', { method: 'POST', body: JSON.stringify(body) });

/** §166: has any work moved? Two signatures to compare with the last answer, and the new to-dos after `after`. */
export interface LiveFresh { id: string; event: 'new' | 'completed' | 'cancelled'; title: string; kind: string; priority: string; createdBy: string | null; createdAt: string; order: boolean; units: string | null }
export const getLive = (after?: string, since?: string) =>
  call<{ ok: true; todos: string; claims: string; top: string; at: string; fresh: LiveFresh[] } | { ok: false; message?: string }>(
    `/api/todos?live=1${after ? `&after=${encodeURIComponent(after)}` : ''}${since ? `&since=${encodeURIComponent(since)}` : ''}`);

/* ── updates — the timeline of a task or a claim (§77) ──────────────── */

export type { WorkUpdate } from './lib/todos.ts';
type UpdatesResult = { ok: true; updates: import('./lib/todos.ts').WorkUpdate[] } | { ok: false; message?: string; error?: string };
export const getTaskUpdates = (id: string) => call<UpdatesResult>(`/api/todos?updates=${encodeURIComponent(id)}`);
/** A to-do's files (owner, Oct 2026): in Drive, from Kaizen or from Slack. */
export interface TodoFile { id: string; name: string; url: string; mime: string | null; source: 'app' | 'slack'; by: string; at: string }
/** Owner, 2026-10-28: a handyman's job the to-do holds — its photos and charges, audited from the task (functions/_lib/pay-check.ts). */
export interface ProofJob {
  id: string; title: string; status: string; vendor: string; cost: number | null; estimate: number | null; flag: string | null;
  resolution: string | null; photos: { stage: 'before' | 'after'; name: string; url: string }[];
  charges: { id: string; amount: number; description: string; status: 'pending' | 'approved' | 'denied'; decisionNote: string | null; photos: { name: string; url: string }[] }[];
}
type FilesResult = { ok: true; files: TodoFile[]; work?: ProofJob[] } | Fail;
export const getTodoFiles = (todoId: string) => call<FilesResult>(`/api/todo-files?todoId=${encodeURIComponent(todoId)}`);
export const uploadTodoFiles = (todoId: string, files: File[]) => {
  const f = new FormData();
  f.append('todoId', todoId);
  for (const x of files) f.append('file', x);
  return fetch('/api/todo-files', { method: 'POST', body: f }).then(r => r.json() as Promise<FilesResult>);
};
export const removeTodoFile = (id: string) => call<FilesResult>('/api/todo-files', { method: 'POST', body: JSON.stringify({ action: 'remove', id }) });
export const getClaimUpdates = (id: string) => call<UpdatesResult>(`/api/claims?updates=${encodeURIComponent(id)}`);
export const postClaimNote = (id: string, body: string) =>
  call<{ ok: boolean; error?: string }>('/api/claims', { method: 'POST', body: JSON.stringify({ action: 'note', id, body }) });

/* ── guest documents (§73) ────────────────────────────────────────── */

export interface GuestFile { fileId: string; name: string; mimeType: string; url: string; updatedAt: string }
export interface StayDocs { folderUrl: string | null; id: GuestFile[]; agreement: GuestFile[] }
export const getGuestDocs = (stays: { resId: string; arrival: string; name: string }[]) =>
  call<{ ok: true; docs: Record<string, StayDocs> } | { ok: false; message?: string }>('/api/guest-docs', {
    method: 'POST', body: JSON.stringify({ action: 'status', stays })
  });
export const syncAgreement = (resId: string) =>
  call<{ ok: true; signed: boolean; available: boolean; pulled: boolean; docs: StayDocs } | { ok: false; message?: string }>(
    '/api/guest-docs', { method: 'POST', body: JSON.stringify({ action: 'agreement', resId }) });
export async function uploadGuestDoc(resId: string, kind: 'id' | 'agreement', file: File) {
  const form = new FormData();
  form.set('resId', resId); form.set('kind', kind); form.set('file', file);
  const res = await fetch('/api/guest-docs-upload', { method: 'POST', body: form });
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as
    { ok: true; docs: StayDocs } | { ok: false; message?: string };
}

export const getRepoDocsBatch = (table: string, column: string, ids: string[]) =>
  call<{ ok: true; docs: Record<string, { folderUrl: string; files: RepoFile[]; truncated: boolean }> } | { ok: false; message?: string }>(
    `/api/repository?op=docsbatch&table=${encodeURIComponent(table)}&column=${encodeURIComponent(column)}` +
    `&ids=${encodeURIComponent(ids.join(','))}`);

/* ── SOPs (§92) ──────────────────────────────────────────────────────── */
import type { Sop, SopSection, SopVersion } from './lib/sops.ts';
export interface SopsResult { ok: boolean; canEdit?: boolean; sections?: SopSection[]; sops?: Sop[]; error?: string }
export const getSops = () => call<SopsResult>('/api/sops');
export const getSopVersions = (id: string) =>
  call<{ ok: boolean; versions?: SopVersion[]; error?: string }>(`/api/sops?versions=${encodeURIComponent(id)}`);
export const sopAction = (body: Record<string, unknown>) =>
  call<{ ok: boolean; sop?: Sop; key?: string; newVersion?: boolean; error?: string }>('/api/sops', { method: 'POST', body: JSON.stringify(body) });

/* ── Slack (§99) ─────────────────────────────────────────────────────── */
import type { SlackConfig } from './lib/slack.ts';
export interface SlackState { ok: boolean; hasToken?: boolean; hasSecret?: boolean; config?: SlackConfig; error?: string; grantedScopes?: string[] | null }
export const getSlack = () => call<SlackState>('/api/slack-settings');
export const slackAction = (body: Record<string, unknown>) =>
  call<SlackState & { team?: string; bot?: string; channels?: { id: string; name: string; private: boolean; member: boolean }[];
                      missing?: number; channel?: { channelId: string; channelName: string };
                      message?: { text: string; blocks: { type: string; text?: { text: string } }[] } }>('/api/slack-settings', { method: 'POST', body: JSON.stringify(body) });

/* ── handymen (§137) ─────────────────────────────────────────────── */

/** One work order as its handyman sees it. */
export interface WorkPage {
  work: { id: string; title: string; description: string | null; unit: string | null; scheduledOn: string | null; startTime: string | null;
          dueOn: string | null; status: string; vendor: string | null; accepted: { at: string; by: string | null } | null; resolution: string | null };
  today: string; address: string | null;
  /** How to get in — only on the day set. */
  access: import('./lib/unit-access.ts').UnitAccess | null;
  photos: { before: number; after: number };
  charges: { id: string; amount: number; description: string; status: 'pending' | 'approved' | 'denied'; decisionNote: string | null }[];
}
type WorkAnswer = { ok: true; page: WorkPage } | Fail;
async function workSend(url: string, headers: Record<string, string>, fields: Record<string, string>, files: File[]): Promise<WorkAnswer> {
  const init: RequestInit = files.length
    ? { method: 'POST', headers, body: (() => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); for (const x of files) f.append('file', x); return f; })() }
    : { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
  const res = await fetch(url, init);
  return await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` })) as WorkAnswer;
}
/** The link the team sends for one work order. */
export const getWorkLink = (token: string) =>
  call<({ ok: true; vendor: string; page: WorkPage }) | Fail>('/api/report-link', { headers: { 'X-Work-Token': token } });
export const workLinkAct = (token: string, fields: Record<string, string>, files: File[]) =>
  workSend('/api/report-link', { 'X-Work-Token': token }, fields, files);
/** A handyman signed in: their work orders. */
/** …or by their own link (owner, 2026-10-25): the cleaners' door, with X-Vendor-Token. */
const vendorPath = (token?: string | null) => token ? '/api/crew-link' : '/api/vendor';
const vendorHeaders = (token?: string | null): Record<string, string> => token ? { 'X-Vendor-Token': token } : {};
/** Other work a handyman asked the team to approve (owner, 2026-10-27) — waiting, or declined lately. */
export interface WorkRequest { id: string; title: string; unit: string | null; estimate: number | null; status: string; at: string }
/** A finished job on their Past tab: its pay as on the invoice, and whether that invoice was paid. */
export type PastJob = VendorJob & { invoice: string; paid: { at: string; method: string } | null };
export interface VendorHomeData { vendor: string; works: WorkPage[]; pay: VendorPage | null; requests?: WorkRequest[]; houses?: { id: string; name: string }[]; past?: PastJob[] }
export const getVendorWork = (period?: string | null, token?: string | null) =>
  call<({ ok: true } & VendorHomeData) | Fail>(`${vendorPath(token)}${period ? `?period=${period}` : ''}`, { headers: vendorHeaders(token) });
/** The team's "View as handyman" (owner, 2026-10-27): their page from the same server code. */
export const getVendorAs = (vendor: string, period?: string | null) =>
  call<({ ok: true } & VendorHomeData) | Fail>(`/api/vendor-admin?${new URLSearchParams({ view: 'vendor', vendor, ...(period ? { period } : {}) })}`);
/** Which door a handyman's page came through — the photos of a work order's findings go back through the same one. */
export type WorkDoor = { workToken: string } | { token?: string | null } | { asVendor: string };
/** One photo named in a work order's description (Drive is the team's), as an object URL for an <img>. */
export async function workPhoto(door: WorkDoor, todoId: string, driveId: string): Promise<string> {
  const q = new URLSearchParams({ work: todoId, photo: driveId });
  const [url, headers] = 'workToken' in door ? ['/api/report-link?' + q, { 'X-Work-Token': door.workToken }]
    : 'asVendor' in door ? [`/api/vendor-admin?${new URLSearchParams({ view: 'vendor', vendor: door.asVendor })}&${q}`, {}]
    : [`${vendorPath(door.token)}?${q}`, vendorHeaders(door.token)];
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}
export const vendorAct = (todoId: string, fields: Record<string, string>, files: File[], token?: string | null) =>
  workSend(vendorPath(token), vendorHeaders(token), { ...fields, todoId }, files);
export const vendorRequest = (fields: Record<string, string>, files: File[], token?: string | null) =>
  workSend(vendorPath(token), vendorHeaders(token), { ...fields, action: 'request' }, files) as Promise<{ ok: boolean; message?: string; requests?: WorkRequest[] }>;
/** The team: the link for a work order's vendor. */
export const vendorLink = (id: string) =>
  call<({ ok: true; link: string; vendor: string; phone: string | null; title: string; unit: string | null; day: string; expires: string }) | Fail>(
    '/api/todos', { method: 'POST', body: JSON.stringify({ action: 'vendorLink', id }) });

/* Reports (owner, 2026-10-15): bugs and requests about Kaizen. */
import type { ReportRow } from './lib/reports.ts';
export const getReports = () => call<{ ok: boolean; all: boolean; me: string; reports: ReportRow[]; message?: string }>('/api/reports');
export const postReport = (body: Record<string, unknown>) =>
  call<{ ok: boolean; id?: string; message?: string }>('/api/reports', { method: 'POST', body: JSON.stringify(body) });

/* ── handymen's pay and payouts (owner, 2026-10-25) ──────────────── */

import type { VendorInvoice, VendorJob } from './lib/vendor-pay.ts';
import type { Payout } from './lib/payouts.ts';

export interface VendorInfo {
  name: string; inDirectory: boolean; active: boolean; trade: string | null; email: string | null; phone: string | null;
  invoicePeriod: InvoicePeriod; stripeAccount: string | null; stripeMode: string | null;
}
export interface VendorPage {
  vendor: VendorInfo; today: string; periods: Period[]; period: Period; jobs: VendorJob[]; openJobs: VendorJob[];
  invoice: VendorInvoice; payout: Payout | null;
}
export const getVendorAdmin = (vendor?: string | null, period?: string | null, to?: string | null) =>
  call<{ ok: true; vendors: (VendorInfo & { open: number; done: number })[]; page: VendorPage | null; slack?: Record<string, string> } | Fail>(
    `/api/vendor-admin?${new URLSearchParams({ ...(vendor ? { vendor } : {}), ...(period ? { period } : {}), ...(period && to ? { to } : {}) })}`);
export const vendorAdminAction = (body: Record<string, unknown>) =>
  call<{ ok: true; pay?: number | null } | Fail>('/api/vendor-admin', { method: 'POST', body: JSON.stringify(body) });
/** The handyman's own Slack channel, where the bot tells them of new work (owner, 2026-10-27). */
export const vendorSlackChannel = (vendor: string, channel?: string) =>
  call<{ ok: true; channel: string; inSlack: boolean; email: string | null } | Fail>('/api/vendor-admin', { method: 'POST', body: JSON.stringify({ action: 'slackChannel', vendor, channel }) });
export const vendorPageLink = (vendor: string, mode?: 'new' | 'off') =>
  call<{ ok: true; link: string | null; phone?: string | null } | Fail>('/api/vendor-admin', { method: 'POST', body: JSON.stringify({ action: 'link', vendor, mode }) });

export interface StripeStatus { configured: boolean; mode: 'test' | 'live' | null; balance: { available: number; pending: number } | null; problem: string | null }
export interface PayeeAccount {
  id: string; mode: string | null; ready?: boolean; detailsSubmitted?: boolean; payoutsEnabled?: boolean; transfers?: string; due?: string[]; problem?: string;
}
export const getPayouts = (kind?: 'cleaner' | 'vendor', payee?: string) =>
  call<{ ok: true; stripe: StripeStatus; payee?: { name: string; email: string | null; account: PayeeAccount | null } | null; payouts?: Payout[] } | Fail>(
    `/api/payouts${kind && payee ? `?${new URLSearchParams({ kind, payee })}` : ''}`);
export const payoutAction = (body: Record<string, unknown>) =>
  call<{ ok: true; link?: string; phone?: string | null; mode?: string; payout?: Payout } | Fail>('/api/payouts', { method: 'POST', body: JSON.stringify(body) });

/** Owner, 2026-10-28: one line of Costs and where it comes from (functions/_lib/expense-audit.ts). */
export interface ExpenseAudit {
  expense: { id: string; date: string; category: string; amount: number; unit: string | null; label: string | null; notes: string | null;
             source: string | null; by: string | null; at: string };
  origin: { kind: 'repair' | 'todo' | 'purchase' | 'field' | 'clean' | 'extra' | 'store' | 'manual' | 'other'; title: string;
            facts: [string, string][]; photos: { name: string; url: string }[]; todoId: string | null; text: string | null };
}
export const getExpenseAudit = (id: string) => call<({ ok: true } & ExpenseAudit) | Fail>(`/api/expenses?audit=${encodeURIComponent(id)}`);

/** Settings → Stripe: the domains Apple Pay / Google Pay may show on inside our pages (functions/api/stripe-domains.ts). */
export type StripeDomain = { domain: string; enabled: boolean; applePay: string | null; googlePay: string | null };
export async function getStripeDomains(): Promise<{ ok: boolean; here?: string; domains?: StripeDomain[]; message?: string }> {
  return fetch('/api/stripe-domains').then(r => r.json() as Promise<{ ok: boolean; here?: string; domains?: StripeDomain[]; message?: string }>).catch(() => ({ ok: false, message: 'No connection.' }));
}
export async function addStripeDomain(domain: string): Promise<{ ok: boolean; message?: string }> {
  return fetch('/api/stripe-domains', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain }) })
    .then(r => r.json() as Promise<{ ok: boolean; message?: string }>).catch(() => ({ ok: false, message: 'No connection.' }));
}

// ── Guest Services → Inbox, the CRM (2026-11-16) ──
import type { GuestAi, InboxRow, Planned, Suggestion as ReplySuggestion, Template, ThreadMsg, MsgStatus } from './lib/inbox.ts';
/** Where the page after this one starts, and how far back this one reached. */
export interface InboxNext { offset: number; before: string | null }
export interface InboxList { ok: true; rows: InboxRow[]; today: string; more: boolean; next: InboxNext; found?: { done: number; left: number; broad: boolean }; live: boolean; aiMode: 'off' | 'suggest'; quo: boolean; templates: Template[] }
export interface StayTask { id: string; title: string; status: string; priority: string; kind: string; dueOn: string | null; assignee: string | null; done: boolean;
  /** A purchase order (made as an order). */
  order?: boolean }
/** A claim or an upsell tied to the stay (Claims & upselling). */
export interface StayCase { id: string; category: string | null; status: string; description: string | null; requested: number; received: number }
/** The free nights around a stay on the listing's live Hostaway calendar (calendarFit). */
export interface ExtendFit { ok: true; freeBefore: number; freeAfter: number; turnIn: boolean; turnOut: boolean; nightPrices: { before: number[]; after: number[] } | null }
export const inboxExtend = (b: { listingId: string | null; arrival: string | null; departure: string | null }) =>
  call<ExtendFit | Fail>('/api/inbox', { method: 'POST', body: JSON.stringify({ action: 'extend', ...b }) });
export interface InboxThread { ok: true; messages: ThreadMsg[]; tasks: StayTask[]; cases?: StayCase[]; portalLink: string | null; phone: string | null; phoneConfirmed?: boolean; plan: Planned[];
  /** The online check-in, when it is done: when, and whether the guest's portal or a person marked it. */
  checkin?: { at: string; source: string; by: string | null } | null;
  /** Drafted when the guest wrote (guest-events.ts draftEvent): a suggestion, or why it could not be written. */
  draft?: (ReplySuggestion & { by: string; sops: string[]; at: string }) | { error: string; at: string } | null;
  /** A bad experience on record (migration 124): the review ask is held while it is open. */
  issue?: { why: string; source: string; by: string | null; at: string } | null;
  /** Every bad-experience record of the stay, the open one first (2026-11-29). */
  issues?: { why: string; source: string; by: string | null; at: string; clearedAt: string | null; clearedBy: string | null }[] }
export interface InboxEvents { ok: true; last: number; waiting: number; fresh: { id: string; conversationId: string; guest: string; preview: string; urgent: boolean }[] }
/** What Hostaway's webhook reported since `since` — Kaizen's own table, no Hostaway call: asked every half minute. */
export const getInboxEvents = (since: number) => call<InboxEvents | Fail>(`/api/inbox?events=${since}`);
export interface Automations { ok: true; templates: Template[]; stats: { id: string; status: MsgStatus; n: number; last: string | null }[]; units: { id: string; name: string }[]; live: boolean }
export const getAutomations = () => call<Automations | Fail>('/api/inbox?automations=1');
export interface InboxSms { ok: true; connected: boolean; phone: string | null; phoneConfirmed?: boolean; note: string; messages: ThreadMsg[] }
export const getInbox = (next?: InboxNext | null) => call<InboxList | Fail>(`/api/inbox${next ? `?offset=${next.offset}${next.before ? `&before=${encodeURIComponent(next.before)}` : ''}` : ''}`);
/** Search Hostaway's history; `skip` = matches already read. */
export const findInbox = (text: string, months: number, skip: number) =>
  call<InboxList | Fail>(`/api/inbox?find=${encodeURIComponent(text)}&months=${months}&skip=${skip}`);
export const getInboxThread = (conversationId: string, reservationId: string) =>
  call<InboxThread | Fail>(`/api/inbox?conversation=${encodeURIComponent(conversationId)}&reservation=${encodeURIComponent(reservationId)}`);
/** One reservation's conversation, shaped like the list (the stay pop-up). */
export const getInboxStay = (reservationId: string) => call<InboxList | Fail>(`/api/inbox?stay=${encodeURIComponent(reservationId)}`);
export const getInboxSms = (reservationId: string) => call<InboxSms | Fail>(`/api/inbox?sms=${encodeURIComponent(reservationId)}`);
export const inboxAction = (body: Record<string, unknown>) =>
  call<{ ok: true; status: MsgStatus; error?: string | null; id?: string } | Fail>('/api/inbox', { method: 'POST', body: JSON.stringify(body) });
export const inboxSuggest = (conversationId: string) =>
  call<{ ok: true; suggestion: ReplySuggestion; by: string; sops: string[] } | Fail>('/api/inbox', { method: 'POST', body: JSON.stringify({ action: 'suggest', conversationId }) });
export interface InboxSettings { ok: true; templates: Template[]; ai: GuestAi; live: boolean; portalUrl: string | null; migrated: boolean; hasClaudeKey: boolean; hasGeminiKey: boolean;
  watch: { watch: boolean; waitMinutes: number }; watchChannel: string | null; migrated117: boolean; lastEventAt: string | null; hookUrl: string }
export const getInboxSettings = () => call<InboxSettings | Fail>('/api/inbox-settings');
export const saveInboxSettings = (body: Record<string, unknown>) =>
  call<InboxSettings | Fail>('/api/inbox-settings', { method: 'POST', body: JSON.stringify(body) });

// ── The help assistant (2026-11-17): the Repository by rules, the SOPs by a light model ──
import type { RepoAnswer } from './lib/assistant.ts';
export type AssistantAnswer =
  | { ok: true; kind: 'records'; hits: RepoAnswer[]; canReveal: boolean; answer?: string; found?: boolean; by?: string | null }
  | { ok: true; kind: 'sops' | 'none'; answer: string; sops?: { id: string; title: string }[]; missing?: string; by?: string | null };
export const askAssistant = (question: string) =>
  call<AssistantAnswer | Fail>('/api/assistant', { method: 'POST', body: JSON.stringify({ question }) });

/** Settings → Integrations → AI → AI tasks (src/lib/ai-tasks.ts). */
export interface AiTaskState {
  key: import('./lib/ai-tasks.ts').AiTaskKey; steps: import('./lib/ai-tasks.ts').AiStep[]; saved: boolean;
  last: { at: string; by: string | null; errors: string[] } | null;
}
export type AiTasksResult = { ok: true; migrated: boolean; keys: { gemini: boolean; claude: boolean }; tasks: AiTaskState[] } | { ok: false; message?: string };
export const getAiTasks = () => call<AiTasksResult>('/api/ai-tasks');
export const saveAiTask = (body: { task: string; steps?: import('./lib/ai-tasks.ts').AiStep[]; reset?: boolean }) =>
  call<AiTasksResult>('/api/ai-tasks', { method: 'POST', body: JSON.stringify(body) });

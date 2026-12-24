/**
 * Guest Services → Payments (owner, 2026-11-26): what each guest paid in the portal and what was done with it — refunds,
 * deposits released or kept — and which listings have Hostaway's refundable deposit switched on. Pure: the money rules the
 * screen and the server share, so the buttons never offer what the server would refuse.
 */
import type { GuestPayment, PaidLine } from './guest-payments.ts';

/** Stripe keeps a card hold about 7 days (online card payments); after that it lapses and nothing can be captured. */
export const HOLD_DAYS = 7;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The charges in a payment (not the held deposit). */
export const chargesOf = (lines: PaidLine[]) => r2(lines.filter(l => !l.hold).reduce((a, l) => a + l.amount, 0));
/** The deposit held in a payment. */
export const holdOf = (lines: PaidLine[]) => r2(lines.filter(l => l.hold).reduce((a, l) => a + l.amount, 0));

/** What can still be refunded: what was captured, less what came back already. Only a paid (captured) payment. */
export function refundable(p: Pick<GuestPayment, 'status' | 'amount' | 'refunded'>): number {
  return p.status === 'paid' ? Math.max(0, r2(p.amount - p.refunded)) : 0;
}

/**
 * A hold Stripe let go by itself (2026-12-24): nothing was charged, the deposit included — and the extras inside it, which
 * go back to Pending (hold-lapse.ts). `reason` is what the stay's log says.
 */
export function lapseOf(lines: PaidLine[]): { hold: number; charges: PaidLine[]; amount: number; reason: string } {
  const charges = lines.filter(l => !l.hold && l.amount > 0);
  const amount = chargesOf(charges);
  const reason = 'Hold lapsed in Stripe after 7 days, nobody captured it — nothing charged'
    + (charges.length ? `; ${charges.map(c => c.label).join(' + ')} ($${amount.toFixed(2)}) back to Pending` : '');
  return { hold: holdOf(lines), charges, amount, reason };
}

/** One thing done with a payment (guest_payment_actions), as the reservation and Payments show it under its items. */
export type PayEvent = { kind: 'refund' | 'release' | 'capture' | 'lapse'; amount: number; reason: string | null; at: string; by: string };
export function eventText(e: PayEvent): string {
  const d = e.at.slice(0, 10), by = e.by.includes('@') ? e.by.split('@')[0] : e.by;
  const $ = `$${e.amount.toFixed(2)}`;
  if (e.kind === 'lapse') return `○ Hold of ${$} lapsed in Stripe (7 days), nothing charged · ${d}`;
  if (e.kind === 'release') return `○ Deposit ${$} released · ${d} · by ${by}`;
  if (e.kind === 'capture') return `✓ Deposit kept ${$} · ${d} · by ${by}${e.reason ? ` — ${e.reason}` : ''}`;
  return `↺ Refunded ${$} · ${d} · by ${by}${e.reason ? ` — ${e.reason}` : ''}`;
}

/** Days left on a hold (0 = its last day), from today (YYYY-MM-DD). */
export function holdDaysLeft(endsOn: string, today: string): number {
  return Math.round((Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000);
}

/** The last day the hold can be captured (YYYY-MM-DD, UTC) — created + 7 days. */
export function holdEndsOn(createdIso: string): string {
  const d = new Date(createdIso);
  d.setUTCDate(d.getUTCDate() + HOLD_DAYS);
  return d.toISOString().slice(0, 10);
}

/**
 * Keeping part of a deposit = capturing the charges plus what is kept; the rest of the hold goes back to the guest.
 * Null when the amount is not between $0.01 and the deposit.
 */
export function captureFor(lines: PaidLine[], keep: number): number | null {
  const hold = holdOf(lines);
  if (!(keep > 0) || r2(keep) > hold) return null;
  return r2(chargesOf(lines) + keep);
}

/** Damage protection a completed check-in picked. */
export type ProtectionPick = 'waiver' | 'deposit' | 'none' | 'unknown';
export const pickOf = (v: unknown): ProtectionPick => v === 'waiver' || v === 'deposit' || v === 'none' ? v : 'unknown';

export interface PickTally { completed: number; waiver: number; deposit: number; none: number; unknown: number }
export function tally(picks: ProtectionPick[]): PickTally {
  const t: PickTally = { completed: picks.length, waiver: 0, deposit: 0, none: 0, unknown: 0 };
  for (const p of picks) t[p]++;
  return t;
}
/** "40%" of the completed check-ins; "—" with none. */
export const share = (n: number, of: number) => of > 0 ? `${Math.round((n / of) * 100)}%` : '—';

/** What a pending payment is, for the reminder and the list. */
export interface PendingInfo { first: string | null; unit: string | null; what: string; amount: number | null; method: 'rc' | 'card'; link: string | null }

/**
 * The reminder the team sends (owner, 2026-11-26: "a reminder to the guest" for a waiver picked and not paid). A draft: the
 * person reads it and may change it before it goes. Airbnb stays pay the request sent on Airbnb first, the card link second.
 */
export function reminderText(p: PendingInfo): string {
  const hi = p.first ? `Hi ${p.first},` : 'Hi,';
  const what = `${p.what}${p.amount != null ? ` ($${p.amount.toFixed(2).replace(/\.00$/, '')})` : ''}`;
  const where = p.unit ? ` for your stay at ${p.unit}` : ' for your stay';
  const how = p.method === 'rc'
    ? ` Please accept the payment request we sent you on Airbnb (Resolution Center).${p.link ? ` You can also pay by card in your online check-in: ${p.link}` : ''}`
    : p.link ? ` You can complete it in your online check-in: ${p.link}` : ' You can complete it in your online check-in.';
  return `${hi} a quick reminder that the ${what}${where} is still pending.${how} Thank you!`;
}

/* ── Period and filters (owner, 2026-12-03: "any period I want, filter by the kind of charge, and whether it is done") ── */

/** The kinds of charge a guest pays, as the filter lists them. Keys = the portal's item keys (guest_payments lines, upsell_charges.item). */
export const PAY_TYPES = [
  { key: 'waiver', label: 'Damage waiver' }, { key: 'deposit', label: 'Security deposit' },
  { key: 'early-checkin', label: 'Early check-in' }, { key: 'late-checkout', label: 'Late check-out' },
  { key: 'extra-nights', label: 'Extra nights' }, { key: 'pet', label: 'Pet fee' },
  { key: 'parking', label: 'Covered parking' }, { key: 'other', label: 'Other' },
] as const;
export type PayType = typeof PAY_TYPES[number]['key'];
const KNOWN = new Set<string>(PAY_TYPES.map(t => t.key));

/** The kind of a line or charge. A team charge for the check-in bill is item 'checkin'; its label says waiver or deposit. */
export function typeOf(item: string | null | undefined, label = ''): PayType {
  if (item === 'checkin') return /deposit/i.test(label) ? 'deposit' : 'waiver';
  if (item === 'pets') return 'pet';
  return item && KNOWN.has(item) ? item as PayType : 'other';
}

/** Where a row stands: finished, still to do (owed, deposit held, Hostaway not set up), or given back / called off. */
export type PayState = 'done' | 'open' | 'back';

export function paymentState(p: { status: GuestPayment['status']; followUps: { done: boolean }[]; holdEndsOn?: string | null }, today?: string): PayState {
  if (p.status === 'refunded') return 'back';
  // A hold past its last day was let go by Stripe (nothing charged) even when the row still says held: nothing left to do.
  const lapsed = p.status === 'held' && !!today && !!p.holdEndsOn && p.holdEndsOn < today;
  if ((p.status === 'held' && !lapsed) || p.followUps.some(t => !t.done)) return 'open';
  return 'done';
}

/**
 * What a payment brought in, all of it or only the lines of one kind: a held deposit nothing yet; a released one only its other
 * lines; a kept deposit the part kept (captured beyond the charges). Refunds come off in proportion.
 */
export function collectedOf(p: { status: GuestPayment['status']; amount: number; refunded: number; lines: PaidLine[] }, type?: PayType | null): number {
  if (p.status === 'held') return 0;
  const kept = p.status === 'paid' ? Math.max(0, r2(p.amount - chargesOf(p.lines))) : 0;
  const part = (l: PaidLine) => l.hold ? 0 : l.amount;
  const gross = r2(p.lines.reduce((s, l) => s + part(l), 0) + kept);
  const net = Math.max(0, r2(gross - p.refunded));
  if (!type) return net;
  const mine = r2(p.lines.filter(l => typeOf(l.item, l.label) === type).reduce((s, l) => s + part(l), 0) + (type === 'deposit' ? kept : 0));
  return gross > 0 ? r2(mine * net / gross) : 0;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A custom period from the screen: both days, in order, at most two years. Null = not usable. */
export function periodOf(from: unknown, to: unknown): { from: string; to: string } | null {
  if (typeof from !== 'string' || typeof to !== 'string' || !DAY.test(from) || !DAY.test(to) || from > to) return null;
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000;
  return Number.isFinite(span) && span <= 731 ? { from, to } : null;
}
/** The day after (YYYY-MM-DD) — a period's end is the start of the day after its last day. */
export function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * One status language for guest money, and the matching that keeps a charge from being asked for twice (owner, 2026-12-10:
 * Tiffani McCain paid the pet fee by card and Kaizen still had a Resolution Center request open for it).
 *
 * How payment desks do it (Stripe, QuickBooks "undeposited funds", Hostaway's own ledger): every request for money is an
 * obligation, every receipt from any channel (card, Airbnb's Resolution Center, the team marking it) is matched against the
 * obligations of the same stay and kind; a match settles it, and what does not match cleanly is an exception a person looks
 * at. Here: a payment (paid, or held with the deposit) covers its kinds; a pending request for a covered kind is "already
 * paid", a second receipt for the same kind is "paid twice". Pure: the server and the screens share it.
 */

/** Badge tones: green paid, blue on the card / in progress, amber owed, red needs a person, grey nothing owed. */
export type PayTone = 'ok' | 'info' | 'attn' | 'bad' | 'off';
export interface Badge { tone: PayTone; icon: 'check' | 'clock' | 'alert' | 'ban' | 'undo' | 'warning'; word: string }

/** A portal payment's state (guest_payments.status); a held deposit past its last day is lapsed — Stripe let it go. */
export function paymentBadge(status: string, lapsed = false, daysLeft: number | null = null): Badge {
  if (status === 'paid') return { tone: 'ok', icon: 'check', word: 'Paid' };
  if (status === 'held') {
    if (lapsed || (daysLeft != null && daysLeft < 0)) return { tone: 'off', icon: 'ban', word: 'Hold lapsed' };
    // Its last two days (2026-12-24): Stripe lets it go by itself after 7 — Release or Keep before that.
    if (daysLeft != null && daysLeft <= 2) return { tone: 'attn', icon: 'clock', word: daysLeft === 0 ? 'Hold ends today' : `Hold ends in ${daysLeft}d` };
    return { tone: 'info', icon: 'clock', word: 'Held on card' };
  }
  if (status === 'refunded') return { tone: 'off', icon: 'undo', word: 'Refunded' };
  // Let go by Stripe after 7 days, not by the team (136): nothing was charged, extras included.
  if (status === 'released') return lapsed ? { tone: 'off', icon: 'ban', word: 'Lapsed, not charged' } : { tone: 'off', icon: 'undo', word: 'Released' };
  return { tone: 'off', icon: 'warning', word: status };
}

/** The deposit of a stay (deposit_holds, 137): card saved and the hold to come, held, refused, called off. */
export function depositBadge(d: { status: string; hold_on: string; release_on: string; error: string | null; amount: number }): Badge & { detail: string } {
  const $ = `$${d.amount.toFixed(2)}`;
  if (d.status === 'scheduled') return { tone: 'info', icon: 'clock', word: `Deposit ${$} to hold`, detail: `card saved · held on ${d.hold_on}` };
  if (d.status === 'held') return { tone: 'info', icon: 'clock', word: `Deposit ${$} held`, detail: `let go on ${d.release_on} unless damage is reported` };
  if (d.status === 'failed') return { tone: 'bad', icon: 'alert', word: `Deposit ${$} not held`, detail: d.error ?? 'Stripe refused it' };
  if (d.status === 'cancelled') return { tone: 'off', icon: 'ban', word: `Deposit ${$} not needed`, detail: d.error ?? 'called off' };
  return { tone: 'off', icon: 'undo', word: `Deposit ${$} done`, detail: `released or kept — see the payment` };
}

/** A request the team or Kaizen made (upsell_charges.status). */
export function chargeBadge(status: string): Badge {
  if (status === 'paid') return { tone: 'ok', icon: 'check', word: 'Paid' };
  if (status === 'pending') return { tone: 'attn', icon: 'clock', word: 'Pending' };
  if (status === 'cancelled') return { tone: 'off', icon: 'ban', word: 'Cancelled' };
  return { tone: 'off', icon: 'warning', word: status };
}

export const CONFLICT_BADGE: Record<Conflict['kind'], Badge> = {
  'already-paid': { tone: 'bad', icon: 'alert', word: 'Already paid' },
  'paid-twice': { tone: 'bad', icon: 'alert', word: 'Paid twice' },
};

export interface MatchPayment { id: string; reservationId: string | null; status: string; livemode: boolean; claimId?: string | null;
  lines: { item: string; label?: string; amount: number; hold?: boolean }[] }
export interface MatchCharge { id: string; reservationId: string; claimId?: string | null; item: string | null; label: string; amount: number;
  status: string; method: string; livemode?: boolean }

export interface Conflict {
  /** already-paid: a request still open for a kind the guest already paid; paid-twice: two receipts for one kind. */
  kind: 'already-paid' | 'paid-twice';
  reservationId: string; item: string;
  /** The request to cancel (already-paid) or the second receipt (paid-twice). */
  chargeId: string;
  /** The payment that covers it: a Stripe session, or another charge ("charge:<id>"). */
  paidBy: string;
  amount: number; label: string;
}

/** Kinds a pending request can be matched on. 'checkin' is a bill of several kinds — the check-in's own flow drops it (dropRc). */
const kindOf = (item: string | null | undefined) => item === 'pets' ? 'pet' : item ?? '';
const MATCHABLE = (item: string) => !!item && item !== 'checkin' && item !== 'other' && item !== 'deposit';

/**
 * The exceptions across these payments and charges. A payment covers a kind with a line that is not the deposit hold, when it
 * is paid or held (a held payment's charges are taken when the hold is released or kept). A team charge paid by card has its
 * own guest_payments row (claim_id = the charge's case): that row is the same money, not a second one.
 */
export function conflicts(payments: MatchPayment[], charges: MatchCharge[]): Conflict[] {
  const out: Conflict[] = [];
  // reservation|kind → who paid it first
  const covered = new Map<string, { by: string; claimId: string | null }>();
  const key = (r: string, k: string) => `${r}|${k}`;
  const pays = payments.filter(p => p.reservationId && p.livemode && (p.status === 'paid' || p.status === 'held'));
  for (const p of pays) for (const l of p.lines) {
    const k = kindOf(l.item);
    if (l.hold || !MATCHABLE(k)) continue;
    const at = key(p.reservationId!, k);
    const first = covered.get(at);
    if (first && first.by !== p.id && !(first.claimId && first.claimId === p.claimId)) {
      out.push({ kind: 'paid-twice', reservationId: p.reservationId!, item: k, chargeId: `payment:${p.id}`, paidBy: first.by, amount: l.amount, label: l.label ?? k });
    } else if (!first) covered.set(at, { by: p.id, claimId: p.claimId ?? null });
  }
  const live = charges.filter(c => c.livemode !== false);
  // A paid charge is a receipt too (an Airbnb request marked received; a card link's own payment is the same money).
  for (const c of live.filter(c => c.status === 'paid')) {
    const k = kindOf(c.item);
    if (!MATCHABLE(k)) continue;
    const at = key(c.reservationId, k);
    const first = covered.get(at);
    if (first && !(c.claimId && first.claimId === c.claimId)) {
      out.push({ kind: 'paid-twice', reservationId: c.reservationId, item: k, chargeId: c.id, paidBy: first.by, amount: c.amount, label: c.label });
    } else if (!first) covered.set(at, { by: `charge:${c.id}`, claimId: c.claimId ?? null });
  }
  for (const c of live.filter(c => c.status === 'pending')) {
    const k = kindOf(c.item);
    if (!MATCHABLE(k)) continue;
    const first = covered.get(key(c.reservationId, k));
    if (first && !(c.claimId && first.claimId === c.claimId)) {
      out.push({ kind: 'already-paid', reservationId: c.reservationId, item: k, chargeId: c.id, paidBy: first.by, amount: c.amount, label: c.label });
    }
  }
  return out;
}

/** What the screens say about a conflict, one line. */
export function conflictText(c: Conflict): string {
  const by = c.paidBy.startsWith('charge:') ? `request #${c.paidBy.slice(7)}` : 'card (guest portal)';
  return c.kind === 'already-paid'
    ? `${c.label} is still requested, but the guest already paid it by ${by}. Cancel this request — do not create it in Airbnb.`
    : `${c.label} was paid twice (also by ${by}). Check both and refund one.`;
}

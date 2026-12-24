/**
 * The security deposit, held when it protects the check-out (owner, 2026-12-24: "the holds should last according to the
 * check-out, not just 7 days"). A card hold lasts 7 days at Stripe and cannot be stretched, so the online check-in only
 * SAVES the card (the extras are charged at once, apart) and the clock places the hold later, off-session:
 *
 *   hold on  = the latest of: today, the arrival day, check-out − 4 days   → the hold still stands RELEASE_AFTER days after check-out
 *   release  = check-out + RELEASE_AFTER days, unless the team kept part of it or a damage case is open on the stay
 *
 * One hold a stay, no renewals (a renewal would show the guest two holds for a moment). Pure; functions/_lib/deposit-hold.ts runs it.
 */
import { addDays, type DateStr } from './dates.ts';

/** Days after check-out the deposit is let go when nobody reported damage (owner proposal: 2). */
export const RELEASE_AFTER = 2;
/** A hold placed on day D can be captured through D + 6 (Stripe: 7 days); kept with a day to spare. */
const HOLD_LIFE = 6;

export interface HoldPlan { holdOn: DateStr; releaseOn: DateStr }

export function holdPlan(arrival: DateStr, departure: DateStr, today: DateStr): HoldPlan {
  const latestStart = addDays(departure, RELEASE_AFTER - HOLD_LIFE);
  const holdOn = [today, arrival, latestStart].sort().at(-1)! as DateStr;
  return { holdOn, releaseOn: addDays(departure, RELEASE_AFTER) };
}

/**
 * The one line the guest reads above Stripe's button when the card is saved (owner, 2026-12-24: only what is needed;
 * the full terms are behind the portal's "?"). Every check-in saves it: the deposit's hold, or damage the waiver
 * does not cover (intentional, or above its limit).
 */
export function cardConsent(deposit: number, plan: HoldPlan | null): string {
  if (!(deposit > 0)) return 'Your card is saved securely by Stripe, only for damage the waiver does not cover.';
  const $ = `$${deposit.toFixed(2).replace(/\.00$/, '')}`;
  return `Your card is saved securely by Stripe for the ${$} deposit: a hold${plan ? ` on ${plan.holdOn}` : ''}, nothing charged, released after check-out.`;
}

/** Stripe's off-session errors (its message: stripeCall keeps no code), said for the team. */
export function holdError(message: string): string {
  const m = message.replace(/^Stripe:\s*/, '');
  // Not a bare /authenticat/: Stripe's other errors link to …/connect/authentication.
  if (/requires authentication|authentication_required|3-?D ?Secure/i.test(m)) return 'the bank asked the guest to confirm it (3-D Secure) — they must authorize it themselves';
  if (/expired/i.test(m)) return 'the card has expired';
  if (/declined|insufficient/i.test(m)) return `the card was declined (${m})`;
  return m;
}

/**
 * The reconciliation pass (owner, 2026-12-10: "it is odd that this is not checked"). The payment hooks cancel a duplicate
 * request the moment money comes in (guest-pay.ts, charge-settle.ts); this pass catches what a hook missed — a webhook that
 * failed, a request opened after the payment, an older rule. It matches every open request against the money already in
 * (payments-match.ts) and:
 *  - cancels an open Airbnb Resolution Center request the guest already paid another way (nothing was asked in Airbnb yet,
 *    or the note tells the team not to);
 *  - leaves everything else for a person (a card link already paid, a kind paid twice): the Payments screen lists them in red.
 */
import type { SqlFn } from './accounts.ts';
import { conflicts, type MatchCharge, type MatchPayment } from '../../src/lib/payments-match.ts';
import { todayIn } from '../../src/lib/dates.ts';

export const RECONCILE_BY = 'Kaizen (reconciliation)';

/** The stays' payments and charges, in the matcher's shape. All stays with something pending when no ids are given. */
export async function matchInput(sql: SqlFn, reservationIds?: string[]): Promise<{ payments: MatchPayment[]; charges: MatchCharge[] }> {
  const ids = reservationIds ?? (await sql`SELECT DISTINCT reservation_id FROM upsell_charges WHERE account_id = 1 AND status = 'pending'` as unknown as { reservation_id: string }[]).map(r => r.reservation_id);
  if (!ids.length) return { payments: [], charges: [] };
  const [pays, charges] = await Promise.all([
    sql`SELECT session_id AS id, reservation_id AS "reservationId", status, livemode, claim_id::text AS "claimId", lines
          FROM guest_payments WHERE account_id = 1 AND reservation_id = ANY(${ids})` as unknown as Promise<MatchPayment[]>,
    sql`SELECT id::text AS id, reservation_id AS "reservationId", claim_id::text AS "claimId", item, label, amount::float8 AS amount, status, method, livemode
          FROM upsell_charges WHERE account_id = 1 AND reservation_id = ANY(${ids})` as unknown as Promise<MatchCharge[]>,
  ]);
  return { payments: pays.map(p => ({ ...p, lines: Array.isArray(p.lines) ? p.lines : [] })), charges };
}

export async function reconcilePayments(sql: SqlFn): Promise<{ cancelled: string[]; flagged: number }> {
  const { payments, charges } = await matchInput(sql);
  const found = conflicts(payments, charges);
  const byId = new Map(charges.map(c => [c.id, c]));
  const cancelled: string[] = [];
  for (const f of found) {
    const c = byId.get(f.chargeId);
    if (f.kind !== 'already-paid' || c?.method !== 'rc') continue;
    const [gone] = await sql`UPDATE upsell_charges SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${RECONCILE_BY}
                             WHERE account_id = 1 AND id::text = ${c.id} AND status = 'pending' AND method = 'rc'
                             RETURNING claim_id::text AS claim_id` as { claim_id: string }[];
    if (!gone) continue;
    const how = f.paidBy.startsWith('charge:') ? `through request #${f.paidBy.slice(7)}` : `by card in the guest portal (Stripe ${f.paidBy.slice(0, 16)}...)`;
    await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by)
              VALUES (1, 'claim', ${gone.claim_id}, 'note', ${`Already paid ${how}: Resolution Center request cancelled: ${c.label} $${c.amount.toFixed(2)}. Do not create it in Airbnb; if Airbnb shows a payment too, refund one.`}, ${RECONCILE_BY})`;
    await sql`UPDATE claims SET status = 'Dismissed', resolved_on = COALESCE(resolved_on, ${todayIn('America/New_York')}::date) WHERE account_id = 1 AND id::text = ${gone.claim_id} AND status = 'Open'`.catch(() => {});
    cancelled.push(c.id);
  }
  return { cancelled, flagged: found.length - cancelled.length };
}

/**
 * A deposit hold that lapsed (owner, 2026-12-24: "it is returning everything when there is a deposit and an upsell").
 * Until then a check-in bill with a deposit was ONE manual-capture payment, extras included; nobody captured it within
 * Stripe's 7 days, Stripe cancelled it (`cancellation_reason: automatic`) and the guest got everything back — 35 holds,
 * $420 of extras (Erin Malloy, Tiffani McCain, Sivakumar Jegannathan).
 *
 * recordSession (guest-pay.ts) marks the payment lapsed once (`guest_payments.lapsed`, 136) and calls `onLapse`:
 *  - the stay's log gets a 'lapse' action (amount = the deposit, by Stripe), so the reservation shows it was let go;
 *  - the extras that were inside go back to Pending as ONE card charge (an 'Other upsell' case, need 'amount': Hostaway
 *    was already set up when the guest paid, so paying it again changes nothing there). The case's Slack thread tells
 *    the team; Payments → Pending → Remind… sends the guest the message with the link (agents draft, humans send).
 *
 * `sweepHolds` (the clock's `charges` job, every 5 minutes) re-reads from Stripe the holds older than 7 days, so a
 * lapse is seen even when the webhook does not carry `payment_intent.canceled`.
 */
import type { SqlFn } from './accounts.ts';
import { saveCaseMoney } from './claim-money.ts';
import { notifyClaim } from './slack.ts';
import { stripeKey } from './payouts.ts';
import { todayIn } from '../../src/lib/dates.ts';
import { lapseOf } from '../../src/lib/payments-desk.ts';
import type { PaidLine } from '../../src/lib/guest-payments.ts';

export const LAPSE_BY = 'Stripe (hold lapsed)';

export interface Lapsed { sessionId: string; reservationId: string | null; unitId: string | null; unitName: string | null; guest: string | null;
  email: string | null; lines: PaidLine[]; livemode: boolean; releasedAt: string }

export async function onLapse(sql: SqlFn, ek: string | undefined, p: Lapsed): Promise<{ chargeId: string | null }> {
  const l = lapseOf(p.lines);
  await sql`INSERT INTO guest_payment_actions (account_id, session_id, reservation_id, kind, amount, reason, created_by, created_at)
            VALUES (1, ${p.sessionId}, ${p.reservationId}, 'lapse', ${l.hold}, ${l.reason}, ${LAPSE_BY}, ${p.releasedAt})`;
  // A test payment or a demo one (no stay) owes nothing real.
  if (!l.charges.length || !p.reservationId || !p.livemode) return { chargeId: null };
  const label = `Online check-in: ${l.charges.map(c => c.label).join(' + ')}`.slice(0, 200);
  const [k] = await sql`
    INSERT INTO claims (account_id, unit_id, occurred_on, category, severity, status, description, refund, created_by, reservation_id, reservation_label)
    VALUES (1, ${p.unitId}, ${todayIn('America/New_York')}, 'Other upsell', 'Low', 'Open',
            ${`${label} — $${l.amount.toFixed(2)}. Paid in the online check-in together with the security deposit, as one hold on the card; nobody captured it within Stripe's 7 days, so Stripe let all of it go and nothing was charged. Back to Pending: remind the guest (Payments → Pending → Remind…).`},
            0, ${LAPSE_BY}, ${p.reservationId}, ${`${p.guest ?? 'Guest'} · ${p.unitName ?? ''}`})
    RETURNING id::text AS id` as { id: string }[];
  const claimId = k!.id;
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'claim', ${claimId}, 'status', 'Claim opened — Open', ${LAPSE_BY})`;
  const [row] = await sql`
    INSERT INTO upsell_charges (account_id, claim_id, reservation_id, unit_id, unit_name, guest, guest_email, need, label, item, amount, method, livemode, created_by, lines)
    VALUES (1, ${claimId}::bigint, ${p.reservationId}, ${p.unitId}, ${p.unitName}, ${p.guest}, ${p.email}, 'amount', ${label}, 'checkin', ${l.amount}, 'card', true, ${LAPSE_BY},
            ${JSON.stringify(l.charges.map(c => ({ label: c.label, amount: c.amount, item: c.item, kind: 'charge' })))}::jsonb)
    RETURNING id::text AS id` as { id: string }[];
  await saveCaseMoney(sql, claimId, { requested: l.amount }, LAPSE_BY);
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by)
            VALUES (1, 'claim', ${claimId}, 'note', ${`Card pay link made: ${label} $${l.amount.toFixed(2)} — Hostaway was set up when the guest paid the first time; paying this changes nothing there.`}, ${LAPSE_BY})`;
  if (ek) await notifyClaim(sql, ek, claimId, 'opened', LAPSE_BY).catch(() => {});
  return { chargeId: row!.id };
}

type Record = (sql: SqlFn, key: string, id: string, ek?: string) => Promise<unknown>;

/** The holds Stripe should have let go by now, re-read (a few a tick: one Stripe call each). */
export async function sweepHolds(sql: SqlFn, ek: string, record: Record) {
  const k = await stripeKey(sql, ek).catch(() => null);
  if (!k) return { checked: 0 };
  // This key's mode only: a test hold cannot be read with the live key.
  const rows = await sql`SELECT session_id FROM guest_payments WHERE account_id = 1 AND status = 'held' AND created_at < now() - interval '7 days'
                            AND livemode = ${k.mode === 'live'} ORDER BY created_at LIMIT 5` as { session_id: string }[];
  let checked = 0;
  for (const r of rows) await record(sql, k.key, r.session_id, ek).then(() => checked++).catch(() => {});
  return { checked };
}

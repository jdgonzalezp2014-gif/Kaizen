/**
 * The security deposit, held when it protects the check-out (owner, 2026-12-24; plan in src/lib/deposit-hold.ts).
 *
 *  saveGuestCard   — every real online check-in saves the card (owner: the waiver covers accidental damage only); Stripe
 *                    keeps it, Kaizen only the ids (guest_cards). With the deposit: one `deposit_holds` row, scheduled; placed at once
 *                    when its day is already here.
 *  placeHold       — off-session, manual-capture PaymentIntent for the deposit. Hostaway is read first: a cancelled
 *                    booking is never held, moved dates move the plan. Refused (declined, the bank wants the guest to
 *                    confirm) → 'failed' + an urgent to-do for the team; the stay card shows why.
 *  sweepDeposits   — the clock's `charges` job (every 5 minutes): holds due today, then holds to let go
 *                    (release_on reached, nothing kept, no damage case open on the stay — then the team decides, and the
 *                    badge counts the hold's last days).
 *
 * The placed hold is a guest_payments row keyed by its PaymentIntent (recordHold): Release / Keep / Refund as before.
 * Limit: no page yet for the guest to authorize a refused hold themselves — the team contacts them.
 */
import type { SqlFn } from './accounts.ts';
import { getCredentials } from './accounts.ts';
import { fetchReservationDetail } from './hostaway.ts';
import { stripeCall, stripeKey } from './payouts.ts';
import { mirrorTodos } from './inventory.ts';
import { holdError, holdPlan } from '../../src/lib/deposit-hold.ts';
import { addDays, todayIn, type DateStr } from '../../src/lib/dates.ts';
import { UPSELL_CATEGORIES } from '../../src/lib/claims.ts';
import { recordHold } from './guest-pay.ts';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEAD = /cancel|declin|expire|denied|timedout/i;
export const RELEASE_BY = 'Kaizen (after check-out)';
/** The houses' day — the same Texas day Payments dates things by. */
const today = () => todayIn('America/Chicago');

type HoldRow = { id: string; reservation_id: string | null; unit_id: string | null; unit_name: string | null; guest: string | null; livemode: boolean;
  amount: number; customer: string; payment_method: string; hold_on: string; release_on: string; source_session: string };

type SessionLike = { id: string; livemode: boolean; mode?: string; customer?: string | null; setup_intent?: string | null;
  payment_intent: { payment_method?: string | { id: string } | null } | string | null; metadata: Record<string, string> | null;
  customer_details?: { name?: string | null } | null };

/** The card a check-in saved → guest_cards (ids only), then the deposit's hold scheduled when there is one. */
export async function saveGuestCard(sql: SqlFn, key: string, s: SessionLike, ek?: string): Promise<void> {
  const m = s.metadata ?? {};
  if (!s.customer) return;
  let pm: string | null = null;
  if (s.mode === 'setup' && s.setup_intent) pm = (await stripeCall<{ payment_method: string | null }>(key, 'GET', `/setup_intents/${s.setup_intent}`)).payment_method;
  else if (s.payment_intent && typeof s.payment_intent === 'object') {
    const v = s.payment_intent.payment_method;
    pm = typeof v === 'string' ? v : v?.id ?? null;
  }
  if (!pm) return;
  await sql`INSERT INTO guest_cards (account_id, source_session, reservation_id, livemode, customer, payment_method)
            VALUES (1, ${s.id}, ${m.reservation ?? null}, ${s.livemode}, ${s.customer}, ${pm})
            ON CONFLICT (account_id, source_session) DO NOTHING`;
  const amount = Number(m.deposit);
  if (!(amount > 0) || !m.reservation) return;
  const plan = DAY.test(m.arrival ?? '') && DAY.test(m.departure ?? '') ? holdPlan(m.arrival!, m.departure!, today())
    : { holdOn: today(), releaseOn: addDays(today(), 2) };  // dates unknown: placePlan re-reads Hostaway before holding
  const [row] = await sql`
    INSERT INTO deposit_holds (account_id, source_session, reservation_id, unit_id, unit_name, guest, livemode, amount, customer, payment_method, hold_on, release_on)
    VALUES (1, ${s.id}, ${m.reservation}, ${m.unit ?? null}, ${m.unit_name ?? null}, ${m.guest ?? s.customer_details?.name ?? null}, ${s.livemode},
            ${amount}, ${s.customer}, ${pm}, ${plan.holdOn}, ${plan.releaseOn})
    ON CONFLICT (account_id, source_session) DO NOTHING
    RETURNING id::text AS id, reservation_id, unit_id, unit_name, guest, livemode, amount::float8 AS amount, customer, payment_method,
              hold_on::text AS hold_on, release_on::text AS release_on, source_session` as HoldRow[];
  // A check-in done during the stay, or close to check-out: held now.
  if (row && row.hold_on <= today()) await placeHold(sql, key, row, ek);
}

export async function placeHold(sql: SqlFn, key: string, h: HoldRow, ek?: string): Promise<'held' | 'later' | 'cancelled' | 'failed'> {
  if (h.reservation_id && ek) {
    const creds = await getCredentials(sql, ek).catch(() => null);
    const r = creds ? await fetchReservationDetail(creds, h.reservation_id).catch(() => null) : null;
    if (r && DEAD.test(String(r.status ?? ''))) {
      await sql`UPDATE deposit_holds SET status = 'cancelled', error = ${`The reservation is ${String(r.status)} in Hostaway`}, updated_at = now() WHERE account_id = 1 AND id::text = ${h.id}`;
      return 'cancelled';
    }
    if (r && DAY.test(String(r.arrivalDate)) && DAY.test(String(r.departureDate))) {
      const plan = holdPlan(String(r.arrivalDate), String(r.departureDate), today());
      await sql`UPDATE deposit_holds SET hold_on = ${plan.holdOn}, release_on = ${plan.releaseOn}, updated_at = now() WHERE account_id = 1 AND id::text = ${h.id}`;
      if (plan.holdOn > today()) return 'later';
    }
  }
  try {
    const pi = await stripeCall<{ id: string; status: string }>(key, 'POST', '/payment_intents', {
      amount: Math.round(h.amount * 100), currency: 'usd', customer: h.customer, payment_method: h.payment_method,
      'payment_method_types[0]': 'card', capture_method: 'manual', off_session: 'true', confirm: 'true',
      description: `Security deposit hold${h.unit_name ? ` — ${h.unit_name}` : ''} (released after check-out)`,
      'metadata[source]': 'deposit-hold', 'metadata[hold]': h.id, 'metadata[reservation]': h.reservation_id, 'metadata[unit]': h.unit_id,
      'metadata[unit_name]': h.unit_name, 'metadata[guest]': h.guest,
    }, `kz-dephold-${h.id}`);
    await sql`UPDATE deposit_holds SET status = 'held', payment_intent = ${pi.id}, placed_at = now(), error = NULL, updated_at = now() WHERE account_id = 1 AND id::text = ${h.id}`;
    await recordHold(sql, key, pi.id, ek);
    return 'held';
  } catch (e) {
    const why = holdError(e instanceof Error ? e.message : String(e));
    const todo = await failedTodo(sql, ek, h, why).catch(() => null);
    await sql`UPDATE deposit_holds SET status = 'failed', error = ${why}, todo_id = ${todo}, updated_at = now() WHERE account_id = 1 AND id::text = ${h.id}`;
    return 'failed';
  }
}

async function failedTodo(sql: SqlFn, ek: string | undefined, h: HoldRow, why: string): Promise<string | null> {
  if (!h.livemode) return null;
  const [row] = await sql`INSERT INTO todos (account_id, title, description, unit_ids, created_by, kind, status, priority, due_on, reservation_id, reservation_label)
                          VALUES (1, ${`Deposit not held — ${h.unit_name ?? 'unit'}: ${h.guest ?? 'guest'}`.slice(0, 300)},
                                  ${`Kaizen tried to hold the $${h.amount.toFixed(2)} security deposit on the card the guest saved in the online check-in, and Stripe refused: ${why}.\nContact the guest: they can confirm with their bank, or give another card. Until then the stay has no deposit.`},
                                  ${h.unit_id ? [h.unit_id] : []}, 'Kaizen', 'task', 'pending', 'urgent', ${todayIn('America/New_York')}::date, ${h.reservation_id},
                                  ${`${h.guest ?? 'Guest'} · ${h.unit_name ?? ''}`})
                          RETURNING id::text AS id` as { id: string }[];
  await sql`INSERT INTO work_updates (account_id, subject, subject_id, kind, body, created_by) VALUES (1, 'task', ${row!.id}, 'status', 'To-do created by Kaizen (deposit not held).', 'Kaizen')`;
  if (ek) await mirrorTodos(sql, ek, [row!.id], 'Kaizen').catch(() => {});
  return row!.id;
}

/** The clock's pass: holds due, then holds to let go — a few a tick (one Stripe call each, plus Hostaway for a placement). */
export async function sweepDeposits(sql: SqlFn, ek: string) {
  const out = { held: 0, later: 0, cancelled: 0, failed: 0, released: 0 };
  const k = await stripeKey(sql, ek).catch(() => null);
  if (!k) return out;
  const live = k.mode === 'live';
  const due = await (sql`SELECT id::text AS id, reservation_id, unit_id, unit_name, guest, livemode, amount::float8 AS amount, customer, payment_method,
                                hold_on::text AS hold_on, release_on::text AS release_on, source_session
                           FROM deposit_holds WHERE account_id = 1 AND status = 'scheduled' AND hold_on <= ${today()} AND livemode = ${live}
                          ORDER BY hold_on LIMIT 3` as Promise<HoldRow[]>).catch(() => [] as HoldRow[]);  // before 137
  for (const h of due) out[await placeHold(sql, k.key, h, ek)]++;
  const free = await (sql`
    SELECT d.payment_intent FROM deposit_holds d
      JOIN guest_payments p ON p.account_id = d.account_id AND p.session_id = d.payment_intent AND p.status = 'held'
     WHERE d.account_id = 1 AND d.status = 'held' AND d.release_on <= ${today()} AND d.livemode = ${live}
       AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.account_id = 1 AND c.reservation_id = d.reservation_id AND c.status = 'Open'
                        AND NOT (c.category = ANY(${UPSELL_CATEGORIES})))
     ORDER BY d.release_on LIMIT 3` as Promise<{ payment_intent: string }[]>).catch(() => [] as { payment_intent: string }[]);
  for (const r of free) {
    try {
      await stripeCall(k.key, 'POST', `/payment_intents/${r.payment_intent}/cancel`, { cancellation_reason: 'requested_by_customer' }, `kz-release-${r.payment_intent}`);
      const [p] = await sql`SELECT reservation_id, lines FROM guest_payments WHERE account_id = 1 AND session_id = ${r.payment_intent}` as { reservation_id: string | null; lines: { amount: number }[] }[];
      await sql`INSERT INTO guest_payment_actions (account_id, session_id, reservation_id, kind, amount, reason, stripe_id, created_by)
                VALUES (1, ${r.payment_intent}, ${p?.reservation_id ?? null}, 'release', ${Number(p?.lines?.[0]?.amount ?? 0)}, 'Released after check-out — no damage reported', ${r.payment_intent}, ${RELEASE_BY})`;
      await recordHold(sql, k.key, r.payment_intent, ek);
      out.released++;
    } catch (e) { console.error('deposit release', r.payment_intent, e); }
  }
  return out;
}

/** One stay's deposit, as the reservation card shows it: scheduled, held (its payment row says the rest), failed, cancelled. */
export async function depositsOf(sql: SqlFn, reservationId: string | null) {
  return (sql`SELECT id::text AS id, reservation_id, unit_name, guest, livemode, amount::float8 AS amount, hold_on::text AS hold_on, release_on::text AS release_on,
                     status, payment_intent, error, todo_id::text AS todo_id, created_at::text AS created_at
                FROM deposit_holds WHERE account_id = 1 AND (${reservationId ?? ''} = '' OR reservation_id = ${reservationId ?? ''})
                 AND (${reservationId ?? ''} <> '' OR status IN ('scheduled', 'failed'))
               ORDER BY hold_on LIMIT 200` as Promise<DepositRow[]>).catch(() => [] as DepositRow[]);
}
export type DepositRow = { id: string; reservation_id: string | null; unit_name: string | null; guest: string | null; livemode: boolean; amount: number;
  hold_on: DateStr; release_on: DateStr; status: 'scheduled' | 'held' | 'failed' | 'cancelled' | 'done'; payment_intent: string | null; error: string | null;
  todo_id: string | null; created_at: string };

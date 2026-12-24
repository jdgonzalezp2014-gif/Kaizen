/**
 * Guest Services → Payments (owner, 2026-11-26; screen src/screens/Payments.tsx, rules src/lib/payments-desk.ts).
 *
 *  GET  /api/payments?days=N  (or ?from=YYYY-MM-DD&to=YYYY-MM-DD, New York days — owner 2026-12-03) — the portal's payments with their set-up to-dos, the team's upsell charges, the log of
 *                               refunds / released / kept deposits / cancelled charges, the check-ins' protection picks,
 *                               and each active listing's refundable deposit as Hostaway has it now.
 *  POST /api/payments         — { action: 'refund', id, amount, reason } · { action: 'release', id, reason }
 *                               · { action: 'keep', id, amount, reason } · { action: 'cancel-charge', id }
 *                               · { action: 'remind', reservationId, body, what, amount } (a message to the guest)
 *                               · { action: 'rc-received', id, amount? } · { action: 'rc-not-there', id } (an Airbnb request)
 *                               · { action: 'rc-link', id, url } (that request's own Airbnb link, '' clears it — 131)
 *                               · { action: 'dismiss', reservationId, reason? } (a check-in bill off Pending, not charged — 132)
 *                               · { action: 'adjust-item', reservationId, item, amount, chargeId?, line?, reason? } (one item edited / removed / put back — 133)
 *  GET  /api/payments?reservation=ID — one stay's payments and what it still owes (the CRM's reservation card).
 *
 * Pending (owner, 2026-11-26: "a guest picked the waiver but did not pay it"): a check-in bill picked and not paid by card,
 * and every team charge not paid yet (an Airbnb check-in bill is one of those: its Resolution Center request).
 *
 * Every money action re-reads the payment from Stripe afterwards (recordSession), so the row shows what Stripe says, not
 * what was asked. Idempotency keys make a double click one action.
 */
import { matchInput } from './pay-reconcile.ts';
import { conflicts } from '../../src/lib/payments-match.ts';
import type { SqlFn } from './accounts.ts';
import { getCredentials } from './accounts.ts';
import { fetchListingsRaw } from './hostaway.ts';
import { stripeCall, stripeKey } from './payouts.ts';
import { recordPayment } from './guest-pay.ts';
import { depositsOf } from './deposit-hold.ts';
import { cancelCharge, rcNotThere, rcReceived } from './upsell-charge.ts';
import { adjustItem, linesOf, type ReqLine } from './charge-items.ts';
import { adjustLines, adjustable, itemKey, totalOf } from '../../src/lib/charge-adjust.ts';
import { deliver, portalFor } from './guest-outbox.ts';
import type { Env } from './db.ts';
import { SAID_PAID } from '../../src/lib/upsell-charge.ts';
import { MAX_BODY } from '../../src/lib/inbox.ts';
import { captureFor, chargesOf, holdEndsOn, holdOf, nextDay, pickOf, refundable, reminderText, typeOf, type PayType } from '../../src/lib/payments-desk.ts';
import { nyToUtc } from '../../src/lib/hostaway-tasks.ts';
import type { GuestPayment, PaidLine } from '../../src/lib/guest-payments.ts';

const fail = (message: string, status = 400) => ({ ok: false as const, message, status });
const money = (n: number) => `$${n.toFixed(2)}`;

type PayRow = { session_id: string; payment_intent: string | null; livemode: boolean; reservation_id: string | null; unit_id: string | null;
  unit_name: string | null; guest: string | null; lines: PaidLine[]; amount: number; fee: number | null; refunded: number;
  status: GuestPayment['status']; paid_on: string; created_at: string; claim_id: string | null; released_at: string | null; lapsed: boolean };

/** Last N days, or a custom period of New York days (both included). */
export type Period = { days: number } | { from: string; to: string };

export async function paymentsOverview(sql: SqlFn, ek: string, period: Period) {
  const since = 'days' in period ? new Date(Date.now() - period.days * 86400_000).toISOString() : `${nyToUtc(period.from)}+00`;
  const until = 'days' in period ? new Date(Date.now() + 86400_000).toISOString() : `${nyToUtc(nextDay(period.to))}+00`;
  const days = 'days' in period ? period.days : null;
  const [pays, todos, charges, actions, flows, units] = await Promise.all([
    sql`SELECT session_id, payment_intent, livemode, reservation_id, unit_id, unit_name, guest, lines, amount::float8 AS amount, fee::float8 AS fee,
               refunded::float8 AS refunded, status, paid_on::text AS paid_on, created_at::text AS created_at, claim_id::text AS claim_id,
               released_at::text AS released_at, lapsed
          FROM guest_payments WHERE account_id = 1 AND ((created_at >= ${since} AND created_at < ${until}) OR status = 'held') ORDER BY created_at DESC LIMIT 500` as Promise<PayRow[]>,
    // The set-up to-do of an extra paid in the portal names its Stripe session (guest-pay.ts extraTodo).
    sql`SELECT id::text AS id, status, description FROM todos WHERE account_id = 1 AND created_by = 'Guest portal' AND created_at >= ${since}::timestamptz - interval '1 day' AND created_at < ${until}::timestamptz + interval '30 days'` as Promise<TodoRow[]>,
    sql`SELECT id::text AS id, claim_id::text AS claim_id, reservation_id, unit_name, guest, label, item, amount::float8 AS amount, status, method,
               created_by, created_at::text AS created_at, paid_at::text AS paid_at, cancelled_at::text AS cancelled_at, cancelled_by,
               to_jsonb(upsell_charges)->>'rc_url' AS rc_url
          FROM upsell_charges WHERE account_id = 1 AND ((created_at >= ${since} AND created_at < ${until}) OR status = 'pending') ORDER BY created_at DESC LIMIT 300` as Promise<Record<string, unknown>[]>,
    (sql`SELECT a.id::text AS id, a.session_id, a.kind, a.amount::float8 AS amount, a.reason, a.created_by, a.created_at::text AS created_at,
               COALESCE(p.guest, q.guest, (SELECT e.guest FROM guest_events e WHERE e.account_id = 1 AND e.reservation_id = a.reservation_id AND e.guest IS NOT NULL ORDER BY e.id DESC LIMIT 1)) AS guest, COALESCE(p.unit_name, q.unit_name) AS unit_name, p.livemode
          FROM guest_payment_actions a LEFT JOIN guest_payments p ON p.account_id = a.account_id AND p.session_id = a.session_id
          -- an item changed (133) names no payment: the stay's guest and unit from its requests
          LEFT JOIN LATERAL (SELECT u.guest, u.unit_name FROM upsell_charges u WHERE u.account_id = 1 AND u.reservation_id = a.reservation_id ORDER BY u.id DESC LIMIT 1) q ON a.session_id IS NULL
         WHERE a.account_id = 1 AND a.kind NOT IN ('reminder', 'dismiss') AND a.created_at >= ${since} AND a.created_at < ${until} ORDER BY a.created_at DESC LIMIT 300` as Promise<Record<string, unknown>[]>)
      // Without migration 128 there is no log yet: the rest of the screen still answers.
      .catch(() => [] as Record<string, unknown>[]),
    sql`SELECT c.reservation_id, c.listing_id, c.source, c.completed_at::text AS completed_at, f.flow->>'protection' AS protection
          FROM guest_checkins c LEFT JOIN guest_flows f ON f.account_id = c.account_id AND f.reservation_id = c.reservation_id
         WHERE c.account_id = 1 AND c.completed_at >= ${since} AND c.completed_at < ${until}` as Promise<{ reservation_id: string; listing_id: string | null; source: string; completed_at: string; protection: string | null }[]>,
    sql`SELECT id::text AS id, name FROM units WHERE account_id = 1 AND active ORDER BY name` as Promise<{ id: string; name: string }[]>,
  ]);

  // Hostaway now, not a copy: the field changes by hand in Hostaway too. Not read → null per listing, said on screen.
  const creds = await getCredentials(sql, ek).catch(() => null);
  const raw = creds ? await fetchListingsRaw(creds).catch(() => null) : null;
  const dep = new Map((raw ?? []).map(l => [String(l.id), Number(l.refundableDamageDeposit ?? 0) || 0]));

  const payments = shapePayments(pays, todos, await refundsOf(sql, pays.map(p => p.session_id)));

  const checkins = flows.map(f => ({ reservationId: f.reservation_id, listingId: f.listing_id, source: f.source, completedAt: f.completed_at,
    pick: pickOf(f.protection), depositOn: f.listing_id && raw ? (dep.get(f.listing_id) ?? 0) > 0 : null }));
  const listings = units.map(u => ({ id: u.id, name: u.name, deposit: raw ? (dep.get(u.id) ?? 0) : null,
    picks: checkins.filter(c => c.listingId === u.id).map(c => c.pick) }));

  const pending = await pendingFor(sql, ek, null);
  // The exceptions (payments-match.ts): every stay on screen, matched on all its money, whatever the period.
  const ids = [...new Set([...pays.map(p => p.reservation_id), ...charges.map(c => String(c.reservation_id ?? '')), ...pending.map(p => p.reservationId)].filter(Boolean))] as string[];
  const m = await matchInput(sql, ids);
  return { ok: true as const, days, payments, pending, charges, actions, checkins, listings, hostawayRead: !!raw, conflicts: conflicts(m.payments, m.charges),
    deposits: await depositsOf(sql, null) };
}

type TodoRow = { id: string; status: string; description: string };

type RefundRow = { session_id: string; kind: 'refund' | 'release' | 'capture' | 'lapse'; amount: number; reason: string | null; created_at: string; created_by: string };
/** What was done with these payments (guest_payment_actions), any date: refunds, deposits released / kept, holds lapsed (136). */
async function refundsOf(sql: SqlFn, ids: string[]): Promise<RefundRow[]> {
  if (!ids.length) return [];
  return (sql`SELECT session_id, kind, amount::float8 AS amount, reason, created_at::text AS created_at, created_by FROM guest_payment_actions
               WHERE account_id = 1 AND kind IN ('refund', 'release', 'capture', 'lapse') AND session_id = ANY(${ids}) ORDER BY created_at` as Promise<RefundRow[]>).catch(() => []);
}

/** Rows as the screens show them: the set-up to-dos, the hold and its last day, what is left to refund. */
function shapePayments(pays: PayRow[], todos: TodoRow[], refunds: RefundRow[] = []) {
  return pays.map(p => {
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const followUps = todos.filter(t => t.description.includes(p.session_id)).map(t => ({ id: t.id, status: t.status, done: t.status === 'completed' || t.status === 'cancelled' }));
    return {
      id: p.session_id, livemode: p.livemode, reservationId: p.reservation_id, unitId: p.unit_id, unitName: p.unit_name, guest: p.guest,
      lines, amount: Number(p.amount), fee: p.fee == null ? null : Number(p.fee), refunded: Number(p.refunded), status: p.status,
      // The refunds made from Kaizen (owner, 2026-12-17): an item refunded on its own says "<label>: why" — its line shows it.
      refunds: refunds.filter(r => r.session_id === p.session_id && r.kind === 'refund').map(r => ({ amount: Number(r.amount), reason: r.reason, at: r.created_at, by: r.created_by })),
      // Everything given back on it, dated and signed (owner, 2026-12-24: the reservation shows it was released).
      history: refunds.filter(r => r.session_id === p.session_id).map(r => ({ kind: r.kind, amount: Number(r.amount), reason: r.reason, at: r.created_at, by: r.created_by })),
      releasedAt: p.released_at, lapsed: !!p.lapsed,
      paidOn: p.paid_on, createdAt: p.created_at, claimId: p.claim_id, followUps,
      hold: p.status === 'held' ? holdOf(lines) : 0, holdEndsOn: p.status === 'held' ? holdEndsOn(p.created_at) : null,
      refundable: refundable({ status: p.status, amount: Number(p.amount), refunded: Number(p.refunded) }),
    };
  });
}

/** One stay's payments (the CRM's reservation card, owner 2026-11-26): every payment it made, whatever the date. */
export async function reservationPayments(sql: SqlFn, encryptionKey: string, reservationId: string) {
  const [pays, todos] = await Promise.all([
    sql`SELECT session_id, payment_intent, livemode, reservation_id, unit_id, unit_name, guest, lines, amount::float8 AS amount, fee::float8 AS fee,
               refunded::float8 AS refunded, status, paid_on::text AS paid_on, created_at::text AS created_at, claim_id::text AS claim_id,
               released_at::text AS released_at, lapsed
          FROM guest_payments WHERE account_id = 1 AND reservation_id = ${reservationId} ORDER BY created_at DESC LIMIT 50` as Promise<PayRow[]>,
    sql`SELECT id::text AS id, status, description FROM todos WHERE account_id = 1 AND created_by = 'Guest portal' AND reservation_id = ${reservationId}` as Promise<TodoRow[]>,
  ]);
  // Every request on the stay, paid and cancelled too (owner, 2026-12-10: see what was called off apart from what was paid).
  const m = await matchInput(sql, [reservationId]);
  const charges = await sql`SELECT id::text AS id, claim_id::text AS claim_id, label, item, amount::float8 AS amount, status, method, created_by, created_at::text AS created_at,
                                   paid_at::text AS paid_at, cancelled_at::text AS cancelled_at, cancelled_by
                              FROM upsell_charges WHERE account_id = 1 AND reservation_id = ${reservationId} ORDER BY created_at DESC LIMIT 50`;
  return { ok: true as const, payments: shapePayments(pays, todos, await refundsOf(sql, pays.map(p => p.session_id))), pending: await pendingFor(sql, encryptionKey, reservationId), charges,
    conflicts: conflicts(m.payments, m.charges), deposits: await depositsOf(sql, reservationId),
    // A card the check-in saved in Stripe (137) — only that there is one: Kaizen keeps no card details.
    cardSaved: ((await (sql`SELECT 1 FROM guest_cards WHERE account_id = 1 AND reservation_id = ${reservationId} LIMIT 1` as Promise<unknown[]>).catch(() => [])).length > 0) };
}

export interface Pending {
  key: string; reservationId: string; chargeId: string | null; guest: string | null; unit: string | null; what: string; amount: number | null;
  method: 'rc' | 'card'; since: string; said: boolean; rcUrl: string | null; claimId: string | null; /** The kinds it owes (the filter). */ types: PayType[]; lastReminder: { at: string; by: string } | null; draft: string;
  /** The breakdown, one item a line (owner, 2026-12-17); empty = not known yet (a check-in not opened since). `amount` = the lines' charges. */
  lines: PendLine[]; /** A deposit held on the card at payment, apart from the amount. */ hold: number;
}
/**
 * One item of what is owed. `line` = its place in a request (chargeId) — what 'adjust-item' edits; `editable` = the team may change it;
 * `removed` = taken off by the team (the guest never sees it; can be put back); `dup` = the same item also asked elsewhere on the stay.
 */
export interface PendLine { item: string | null; label: string; amount: number; was?: number; hold?: boolean; removed?: boolean; line?: number; editable: boolean; dup?: string }

const PICK_WORD: Record<string, string> = { waiver: 'damage waiver', deposit: 'security deposit' };
// The test stays (guest-stay.ts testReservation): 20-digit ids that start with 77 — never a real reservation.
const TEST_ID = '^77[0-9]{18}$';

/**
 * What guests still owe: team charges not paid (card link or Airbnb's Resolution Center — an Airbnb check-in bill is one),
 * and check-in bills picked in the portal and not paid by card. A stay the team marked checked in owes nothing here.
 */
async function pendingFor(sql: SqlFn, ek: string, reservationId: string | null): Promise<Pending[]> {
  const one = reservationId ?? '';
  const [charges, flows, reminders, dismissed] = await Promise.all([
    sql`SELECT u.id::text AS id, u.claim_id::text AS claim_id, u.reservation_id, u.unit_name, u.guest, u.label, u.item, u.amount::float8 AS amount, u.method, u.created_at::text AS created_at, to_jsonb(u)->>'rc_url' AS rc_url, to_jsonb(u)->'lines' AS lines,
               EXISTS (SELECT 1 FROM work_updates w WHERE w.account_id = 1 AND w.subject = 'claim' AND w.subject_id = u.claim_id::text
                        AND w.kind = 'note' AND w.body LIKE ${`${SAID_PAID}%`}) AS said
          FROM upsell_charges u WHERE u.account_id = 1 AND u.status = 'pending' AND (${one} = '' OR u.reservation_id = ${one})
         ORDER BY u.created_at DESC LIMIT 200` as Promise<{ id: string; reservation_id: string; unit_name: string | null; guest: string | null; label: string;
           claim_id: string; item: string; amount: number; method: string; created_at: string; rc_url: string | null; said: boolean; lines: ReqLine[] | null }[]>,
    sql`SELECT f.reservation_id, f.flow->>'protection' AS protection, f.flow->'extras' AS extras, f.updated_at::text AS updated_at, extract(epoch FROM f.updated_at)::float8 AS upd, un.name AS unit,
               to_jsonb(f)->'bill' AS bill,
               (SELECT e.guest FROM guest_events e WHERE e.account_id = 1 AND e.reservation_id = f.reservation_id AND e.guest IS NOT NULL ORDER BY e.id DESC LIMIT 1) AS guest
          FROM guest_flows f LEFT JOIN units un ON un.account_id = 1 AND un.id::text = f.listing_id
         WHERE f.account_id = 1 AND NOT f.paid_ok AND f.reservation_id !~ ${TEST_ID}
           AND (f.pay_session IS NULL OR f.pay_session NOT LIKE 'rc:%')
           AND (f.flow->>'protection' IN ('waiver', 'deposit') OR COALESCE(f.flow->'extras', '{}'::jsonb) <> '{}'::jsonb
                OR (CASE WHEN jsonb_typeof(to_jsonb(f)->'bill') = 'array' THEN jsonb_array_length(to_jsonb(f)->'bill') ELSE 0 END) > 0)
           AND NOT EXISTS (SELECT 1 FROM guest_checkins c WHERE c.account_id = 1 AND c.reservation_id = f.reservation_id AND c.source = 'team')
           AND (${one} = '' OR f.reservation_id = ${one})
         ORDER BY f.updated_at DESC LIMIT 200` as Promise<{ reservation_id: string; protection: string | null; extras: Record<string, unknown> | null;
           updated_at: string; upd: number; unit: string | null; guest: string | null; bill: (ReqLine & { kind?: string })[] | null }[]>,
    (sql`SELECT DISTINCT ON (reservation_id) reservation_id, created_at::text AS at, created_by AS by FROM guest_payment_actions
          WHERE account_id = 1 AND kind = 'reminder' AND (${one} = '' OR reservation_id = ${one}) ORDER BY reservation_id, created_at DESC` as Promise<{ reservation_id: string; at: string; by: string }[]>)
      .catch(() => [] as { reservation_id: string; at: string; by: string }[]),
    (sql`SELECT DISTINCT ON (reservation_id) reservation_id, extract(epoch FROM created_at)::float8 AS at FROM guest_payment_actions
          WHERE account_id = 1 AND kind = 'dismiss' AND (${one} = '' OR reservation_id = ${one}) ORDER BY reservation_id, created_at DESC` as Promise<{ reservation_id: string; at: number }[]>)
      .catch(() => [] as { reservation_id: string; at: number }[]),
  ]);
  // The team's per-item adjustments on these stays (133): the check-in bills are shown as the guest will pay them.
  const adjRows = flows.length ? await (sql`SELECT reservation_id, item, amount::float8 AS amount FROM charge_adjustments
                                             WHERE account_id = 1 AND reservation_id = ANY(${flows.map(f => f.reservation_id)})` as Promise<{ reservation_id: string; item: string; amount: number }[]>).catch(() => []) : [];
  const adjOf = new Map<string, Record<string, number>>();
  for (const a of adjRows) adjOf.set(a.reservation_id, { ...adjOf.get(a.reservation_id), [a.item]: Number(a.amount) });
  // Taken off by the team (132) — back if the guest changed the picks after that.
  const dropped = new Map(dismissed.map(d => [d.reservation_id, Number(d.at)]));
  const last = new Map(reminders.map(r => [r.reservation_id, { at: r.at, by: r.by }]));
  const first = (name: string | null) => name?.trim().split(/\s+/)[0] ?? null;
  const out: Pending[] = [];
  for (const c of charges) {
    const what = c.item === 'checkin' ? c.label.replace(/^Online check-in:\s*/i, '').toLowerCase() : c.label.replace(/\s*·.*$/, '').toLowerCase();
    const method = c.method === 'rc' ? 'rc' : 'card';
    const link = await portalFor(sql, ek, c.reservation_id).catch(() => null);
    const lines: PendLine[] = linesOf(c).map((l, i) => ({ item: l.item, label: l.label, amount: l.amount, line: i, editable: true }));
    out.push({ key: `c${c.id}`, reservationId: c.reservation_id, chargeId: c.id, guest: c.guest, unit: c.unit_name, what, amount: Number(c.amount), method,
      since: c.created_at, said: c.said, rcUrl: c.rc_url, claimId: c.claim_id, types: [typeOf(c.item, c.label)], lastReminder: last.get(c.reservation_id) ?? null,
      draft: reminderText({ first: first(c.guest), unit: c.unit_name, what, amount: Number(c.amount), method, link }), lines, hold: 0 });
  }
  for (const f of flows) {
    if ((dropped.get(f.reservation_id) ?? 0) >= Number(f.upd)) continue;
    // The bill the guest last saw (guest-stay.ts keeps it), after the team's adjustments. Unknown on a check-in not opened since 133.
    const raw = Array.isArray(f.bill) ? f.bill.map(l => ({ ...l, amount: Number(l.amount) })) : null;
    const adj = raw ? adjustLines(raw, adjOf.get(f.reservation_id)) : null;
    const lines: PendLine[] = adj ? [
      ...adj.lines.map(l => ({ item: l.item ?? null, label: l.label, amount: l.amount, was: l.was, hold: l.kind === 'hold' || undefined, editable: adjustable(l.item) })),
      ...adj.removed.map(l => ({ item: l.item ?? null, label: l.label, amount: 0, was: l.amount, hold: l.kind === 'hold' || undefined, removed: true, editable: adjustable(l.item) })),
    ] : [];
    const live = lines.filter(l => !l.removed);
    // Everything on it removed: nothing owed — listed only on the stay's own card, where it can be put back.
    if (adj && !live.length && !one) continue;
    const extras = Object.keys(f.extras ?? {}).length;
    const what = (adj ? live.map(l => l.label.toLowerCase()).join(' and ') : '')
      || [f.protection ? PICK_WORD[f.protection] : null, extras ? `${extras} extra${extras === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ') || 'online check-in payment';
    const charges = adj ? totalOf(live.filter(l => !l.hold)) : null;
    const hold = adj ? totalOf(live.filter(l => l.hold)) : 0;
    const link = await portalFor(sql, ek, f.reservation_id).catch(() => null);
    out.push({ key: `f${f.reservation_id}`, reservationId: f.reservation_id, chargeId: null, guest: f.guest, unit: f.unit, what, amount: charges, method: 'card', lines, hold,
      since: f.updated_at, said: false, rcUrl: null, claimId: null,
      types: [...new Set([...(f.protection === 'waiver' || f.protection === 'deposit' ? [f.protection] : []), ...Object.keys(f.extras ?? {}).map(k => typeOf(k))])] as PayType[], lastReminder: last.get(f.reservation_id) ?? null,
      draft: reminderText({ first: first(f.guest), unit: f.unit, what, amount: charges, method: 'card', link }) });
  }
  // The same item asked twice on one stay (the check-in bill's pet and the sweep's Airbnb request): flagged — only one is collected,
  // paying either cancels the other (recordSession / settleCharge), and editing it changes both (charge-items.ts).
  for (const p of out) for (const l of p.lines) {
    if (l.removed || !l.item || !adjustable(l.item)) continue;
    const other = out.find(o => o !== p && o.reservationId === p.reservationId && o.lines.some(x => !x.removed && x.item && adjustable(x.item) && itemKey(x.item) === itemKey(l.item!)));
    if (other) l.dup = other.chargeId ? `Also asked in request #${other.chargeId} — only one is collected` : 'Also on the check-in bill — only one is collected';
  }
  return out.sort((a, b) => b.since.localeCompare(a.since));
}

/**
 * A payment reminder to the guest, through the stay's Hostaway conversation — the CRM's own sender (guest-outbox deliver):
 * written in guest_messages, so it shows in the conversation; with guest messages off in Settings it is kept, not sent.
 */
async function remind(sql: SqlFn, env: Env, b: Record<string, unknown>, who: string) {
  const reservationId = String(b.reservationId ?? '');
  if (!/^\d{1,20}$/.test(reservationId) || new RegExp(TEST_ID).test(reservationId)) return fail('Which reservation?');
  const body = typeof b.body === 'string' ? b.body.trim() : '';
  if (!body) return fail('Write the message first.');
  if (body.length > MAX_BODY) return fail(`Too long — ${MAX_BODY} characters at most.`);
  const what = reasonOf(b.what) ?? 'payment';
  const amount = Number(b.amount) > 0 ? Number(b.amount) : 0;
  const [row] = await sql`INSERT INTO guest_messages (account_id, reservation_id, conversation_id, listing_id, channel, body, status, send_at, source, created_by)
                          VALUES (1, ${reservationId}, NULL, NULL, 'hostaway', ${body}, 'scheduled', now(), 'manual', ${who}) RETURNING id::text AS id` as { id: string }[];
  const r = await deliver(sql, env, { id: row!.id, reservation_id: reservationId, conversation_id: null, channel: 'hostaway', body, attempts: 0, source: 'manual' });
  if (r.status === 'failed') return fail(r.error ?? 'It did not go.');
  await sql`INSERT INTO guest_payment_actions (account_id, session_id, reservation_id, kind, amount, reason, stripe_id, created_by)
            VALUES (1, NULL, ${reservationId}, 'reminder', ${amount}, ${`Reminder: ${what}`}, ${row!.id}, ${who})`;
  // `sent`, not `status`: the route reads a numeric status as the HTTP one.
  return { ok: true as const, sent: r.status === 'sent', note: r.status === 'sent' ? null : r.error };
}

async function paymentOf(sql: SqlFn, id: string) {
  const [p] = await sql`SELECT session_id, payment_intent, livemode, lines, amount::float8 AS amount, refunded::float8 AS refunded, status
                          FROM guest_payments WHERE account_id = 1 AND session_id = ${id}` as { session_id: string; payment_intent: string | null; livemode: boolean; lines: PaidLine[]; amount: number; refunded: number; status: GuestPayment['status'] }[];
  return p ?? null;
}

async function logAction(sql: SqlFn, id: string, kind: 'refund' | 'release' | 'capture', amount: number, reason: string | null, stripeId: string | null, who: string) {
  await sql`INSERT INTO guest_payment_actions (account_id, session_id, kind, amount, reason, stripe_id, created_by)
            VALUES (1, ${id}, ${kind}, ${amount}, ${reason}, ${stripeId}, ${who})`;
}

const cents = (n: number) => Math.round(n * 100);
const reasonOf = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null;

export async function paymentAction(sql: SqlFn, env: Env, b: Record<string, unknown>, who: string) {
  const ek = env.ENCRYPTION_KEY;
  const action = String(b.action ?? '');
  if (action === 'cancel-charge') return cancelCharge(sql, ek, String(b.id ?? ''), who);
  if (action === 'remind') return remind(sql, env, b, who);
  // An Airbnb Resolution Center request, checked from the stay (owner, 2026-11-26: "confirm or deny"): received → the case is
  // paid and Hostaway is set up (the hour, the nights…, charge-settle.ts); not there → the guest sees it pending again.
  if (action === 'rc-received') return rcReceived(sql, ek, String(b.id ?? ''), b.amount, who);
  if (action === 'rc-not-there') return rcNotThere(sql, String(b.id ?? ''), who);
  if (action === 'rc-link') return rcLink(sql, String(b.id ?? ''), b.url);
  if (action === 'dismiss') return dismiss(sql, b, who);
  // One item of what the guest owes edited, removed or put back (owner, 2026-12-17) — charge-items.ts.
  if (action === 'adjust-item') return adjustItem(sql, ek, b, who);
  const id = String(b.id ?? '');
  // A Checkout session, or a deposit hold the clock placed (its PaymentIntent — deposit-hold.ts, 137).
  if (!/^(cs_(test|live)_|pi_)[A-Za-z0-9]{10,200}$/.test(id)) return fail('Which payment?');
  const p = await paymentOf(sql, id);
  if (!p) return fail('No such payment.', 404);
  if (!p.payment_intent) return fail('Stripe has no payment for it yet — reload.');
  const k = await stripeKey(sql, ek).catch(() => null);
  if (!k) return fail('Stripe is not set up (Settings → Integrations).', 503);
  if (id.startsWith('pi_') ? p.livemode !== (k.mode === 'live') : !id.startsWith(`cs_${k.mode}_`)) return fail(`This is a ${k.mode === 'live' ? 'test' : 'live'} payment; Kaizen's Stripe key is ${k.mode}.`);
  const lines = Array.isArray(p.lines) ? p.lines : [];
  const reason = reasonOf(b.reason);

  if (action === 'refund') {
    const amount = Number(b.amount);
    const max = refundable(p);
    if (!(amount > 0) || cents(amount) > cents(max)) return fail(max > 0 ? `Refund between $0.01 and ${money(max)}.` : 'Nothing left to refund.');
    if (!reason) return fail('Say why — the guest\'s folio and the books keep it.');
    // Keyed on what was refunded before, so the same click twice is one refund and a later one is a new one.
    const r = await stripeCall<{ id: string }>(k.key, 'POST', '/refunds', { payment_intent: p.payment_intent, amount: cents(amount),
      'metadata[by]': who, 'metadata[reason]': reason }, `kz-refund-${id}-${cents(p.refunded)}-${cents(amount)}`);
    await logAction(sql, id, 'refund', amount, reason, r.id, who);
  } else if (action === 'release' || action === 'keep') {
    if (p.status !== 'held') return fail('It is not a held deposit any more — reload.');
    const charges = chargesOf(lines), hold = holdOf(lines);
    if (action === 'release') {
      // A check-in bill holds the charges too: capture only them, the deposit goes back. A deposit alone: cancel the hold.
      if (charges > 0) await stripeCall(k.key, 'POST', `/payment_intents/${p.payment_intent}/capture`, { amount_to_capture: cents(charges) }, `kz-release-${id}`);
      else await stripeCall(k.key, 'POST', `/payment_intents/${p.payment_intent}/cancel`, { cancellation_reason: 'requested_by_customer' }, `kz-release-${id}`);
      await logAction(sql, id, 'release', hold, reason, p.payment_intent, who);
    } else {
      const keep = Number(b.amount);
      const total = captureFor(lines, keep);
      if (total == null) return fail(`Keep between $0.01 and ${money(hold)}.`);
      if (!reason) return fail('Say what the deposit pays for (the damage) — the guest is told.');
      await stripeCall(k.key, 'POST', `/payment_intents/${p.payment_intent}/capture`, { amount_to_capture: cents(total) }, `kz-keep-${id}-${cents(total)}`);
      await logAction(sql, id, 'capture', keep, reason, p.payment_intent, who);
    }
  } else return fail('Unknown action.');

  await recordPayment(sql, k.key, id, ek).catch(() => null);
  return { ok: true as const };
}

/** The Airbnb request's own link on a pending RC charge (owner, 2026-11-27): an airbnb.* https address, or '' to clear it. */
async function rcLink(sql: SqlFn, id: string, raw: unknown) {
  if (!/^\d{1,12}$/.test(id)) return fail('Which charge?');
  const url = typeof raw === 'string' ? raw.trim() : '';
  if (url) {
    let u: URL;
    try { u = new URL(url); } catch { return fail('That is not a link.'); }
    if (u.protocol !== 'https:' || !/(^|\.)airbnb\.[a-z.]+$/i.test(u.hostname) || url.length > 500) return fail('Paste the Airbnb link (https://www.airbnb.com/…).');
  }
  const rows = await sql`UPDATE upsell_charges SET rc_url = ${url || null} WHERE account_id = 1 AND id::text = ${id} AND method = 'rc' RETURNING id` as unknown[];
  return rows.length ? { ok: true as const } : fail('No such Airbnb charge.', 404);
}

/** A check-in bill off Pending without charging it (owner, 2026-11-27: "it should be possible to cancel"). Logged on the stay. */
async function dismiss(sql: SqlFn, b: Record<string, unknown>, who: string) {
  const reservationId = String(b.reservationId ?? '');
  if (!/^\d{1,20}$/.test(reservationId)) return fail('Which reservation?');
  await sql`INSERT INTO guest_payment_actions (account_id, session_id, reservation_id, kind, amount, reason, created_by)
            VALUES (1, NULL, ${reservationId}, 'dismiss', 0, ${reasonOf(b.reason) ?? 'Not charged'}, ${who})`;
  return { ok: true as const };
}
